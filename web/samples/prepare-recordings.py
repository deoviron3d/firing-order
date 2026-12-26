#!/usr/bin/env python3
"""Build licensed, mono Opus loops from pinned real recordings (FFmpeg + Python stdlib)."""
import argparse
import array
import base64
import hashlib
import io
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import wave

RATE = 48000
TARGET = 3.0
OVERLAP = 0.008
ROOT = Path(__file__).resolve().parent
CONFIG = json.loads((ROOT / 'recordings.json').read_text())
LICENSE_URL = {'CC0 1.0':'https://creativecommons.org/publicdomain/zero/1.0/', 'CC BY 3.0':'https://creativecommons.org/licenses/by/3.0/', 'CC BY 4.0':'https://creativecommons.org/licenses/by/4.0/', 'CC BY-SA 3.0':'https://creativecommons.org/licenses/by-sa/3.0/', 'CC BY-SA 4.0':'https://creativecommons.org/licenses/by-sa/4.0/'}


def request(url):
    req = urllib.request.Request(url, headers={'User-Agent':'firing-order-recordings/1', 'Accept':'application/vnd.github+json'})
    with urllib.request.urlopen(req, timeout=60) as response:
        return response.read()


def archive(source, cache):
    folder = cache / source
    folder.mkdir(parents=True, exist_ok=True)
    marker = folder / 'archive.tar.gz'
    if not marker.exists():
        spec = CONFIG['sources'][source]
        marker.write_bytes(request(f"https://codeload.github.com/{spec['repo']}/tar.gz/{spec['commit']}"))
    return marker


def source_path(source, filename, cache):
    spec = CONFIG['sources'][source]
    if source == 'jx':
        local = cache / 'jx' / filename
        if local.exists(): return local
        marker = archive(source, cache)
        with tarfile.open(marker) as tar:
            matches = [m for m in tar.getmembers() if m.name.endswith('/sounds/' + filename)]
            if not matches: raise FileNotFoundError(filename)
            data = tar.extractfile(matches[0]).read()
        local.write_bytes(data)
        return local
    if source == 'supercar':
        for local in (cache / 'justinagaudelli-eng' / 'public' / 'samples' / filename, cache / 'supercar' / filename):
            if local.exists(): return local
        marker = archive(source, cache)
        with tarfile.open(marker) as tar:
            matches = [m for m in tar.getmembers() if m.name.endswith('/public/samples/' + filename)]
            if not matches: raise FileNotFoundError(filename)
            data = tar.extractfile(matches[0]).read()
        local = cache / 'supercar' / filename
        local.parent.mkdir(parents=True, exist_ok=True); local.write_bytes(data)
        return local
    if source == 'supra':
        for local in (cache / 'supra' / 'original.mp3', cache / 'supra' / filename):
            if local.exists(): return local
        local = cache / 'supra' / filename; local.parent.mkdir(parents=True, exist_ok=True)
        data = base64.b64decode(json.loads(request(f"https://api.github.com/repos/{spec['repo']}/git/blobs/{spec['sha']}"))['content'])
        assert hashlib.sha1(data).hexdigest() == spec['sha']
        local.write_bytes(data); return local
    if source == 'redline':
        local = cache / 'redline' / filename
        if local.exists(): return local
        local.parent.mkdir(parents=True, exist_ok=True)
        treefile = cache / 'redline' / 'tree.json'
        if not treefile.exists(): treefile.write_bytes(request(f"https://api.github.com/repos/{spec['repo']}/git/trees/{spec['commit']}?recursive=1"))
        tree = json.loads(treefile.read_text())['tree']
        entry = next(x for x in tree if x['path'] == spec['path'] + '/' + filename)
        data = base64.b64decode(json.loads(request(f"https://api.github.com/repos/{spec['repo']}/git/blobs/{entry['sha']}"))['content'])
        local.write_bytes(data); return local
    raise ValueError(source)


def decode(ffmpeg, path):
    cmd = [ffmpeg, '-v', 'error', '-i', str(path), '-ac', '1', '-ar', str(RATE), '-f', 's16le', '-']
    data = subprocess.run(cmd, check=True, capture_output=True).stdout
    out = array.array('h'); out.frombytes(data)
    if sys.byteorder != 'little': out.byteswap()
    return out


def seam_score(x, p):
    if p < 3 or p + 3 >= len(x): return float('inf')
    a, b, c, d, e, f = x[p-3:p+3]
    return abs(d-c) * 3 + abs(e-c) + abs(d-b) + abs(f-a) * 0.25


def smooth(x):
    return x * x * (3 - 2 * x)


def clip_window(x, cfg):
    overlap = round(RATE * OVERLAP)
    if 'window' in cfg:
        a, b = [round(t * RATE) for t in cfg['window']]
        length = b - a
    else:
        a, b = 0, len(x); length = b - a
    frequency = cfg['ref'] / 60 * cfg['firing']
    if cfg['source'] == 'jx':
        length = min(length, len(x) - a - overlap)
    else:
        available = min(length, len(x) - a) - overlap
        desired = available
        if cfg['source'] == 'supercar' and available > 0.8 * RATE:
            desired = min(RATE, available - 0.12 * RATE)
        elif cfg['source'] == 'redline' and 0.5 * RATE < available < 1.6 * RATE:
            desired = min(RATE, available - 0.12 * RATE)
        cycles = max(1, int(desired * frequency / RATE + 0.5))
        if cycles / frequency * RATE > desired: cycles -= 1
        length = max(1, round(max(1, cycles) / frequency * RATE))
    if length < RATE * 0.10: raise ValueError(f"too short: {cfg['file']} ({length})")
    if cfg['source'] == 'jx':
        lo, hi = max(0, a - round(RATE * 0.04)), min(len(x) - length - overlap, a + round(RATE * 0.04))
    else:
        lo, hi = a, min(len(x) - length - overlap, b - length - overlap)
        if hi < lo: hi = lo
        hi = min(hi, lo + round(RATE * (0.3 if cfg['source'] == 'supercar' or b-a < 1.6*RATE else 0.08)))
    candidates = range(lo, hi + 1, max(1, RATE // 4000))
    start = min(candidates, key=lambda p: (seam_score(x, p + length), abs(p - a)))
    return start, length, overlap


def loop(x, start, length, overlap):
    cycle = array.array('h', x[start:start + length])
    for i in range(overlap):
        fade = smooth(i / max(1, overlap - 1))
        cycle[i] = round(x[start + i] * fade + x[start + length + i] * (1 - fade))
    repeats = max(1, round(TARGET * RATE / length))
    if repeats * length / RATE < 2: repeats = math.ceil(2 * RATE / length)
    if repeats * length / RATE > 4: repeats = max(1, math.floor(4 * RATE / length))
    out = cycle * repeats
    rms = math.sqrt(sum(v * v for v in out) / len(out))
    peak = max(abs(v) for v in out)
    scale = min(0.11 * 32768 / max(1, rms), 0.89 * 32768 / max(1, peak))
    for i, v in enumerate(out): out[i] = round(v * scale)
    if sys.byteorder != 'little': out.byteswap()
    raw = out.tobytes()
    if sys.byteorder != 'little': out.byteswap()
    jump = abs(out[0] - out[-1]) / 32768
    rms_out = math.sqrt(sum(v * v for v in out) / len(out)) / 32768
    peak_out = max(abs(v) for v in out) / 32768
    return raw, repeats, {'duration':len(out)/RATE,'rmsDb':round(20*math.log10(max(1e-8,rms_out)),2),'peakDb':round(20*math.log10(max(1e-8,peak_out)),2),'seamJumpDb':round(20*math.log10(max(1e-8,jump)),2)}


def encode(ffmpeg, raw, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(suffix='.wav') as tmp:
        with wave.open(tmp.name, 'wb') as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE); w.writeframes(raw)
        subprocess.run([ffmpeg,'-v','error','-y','-i',tmp.name,'-c:a','libopus','-b:a','64k','-vbr','on','-application','audio','-compression_level','10','-map_metadata','-1',str(destination)],check=True,capture_output=True)


def format_manifest(m):
    lines = ['{', f'  "version": {m["version"]},', f'  "gain": {m["gain"]},', f'  "recordedGain": {m["recordedGain"]},']
    for section in ('families','packs','engines','builds','credits'):
        lines.append(f'  "{section}": {{')
        items = list(m[section].items())
        for i,(key,value) in enumerate(items):
            lines.append(f'    {json.dumps(key,ensure_ascii=False)}: {json.dumps(value,ensure_ascii=False,separators=(", ", ": "))}{"," if i+1<len(items) else ""}')
        lines.append('  }' + (',' if section != 'credits' else ''))
    lines.append('}'); return '\n'.join(lines)+'\n'


def rpm_method(c):
    if c.get('rpmMethod'): return c['rpmMethod']
    if c['source'] == 'supra': return 'inferred'
    if c['source'] == 'redline': return 'declared' if c['file'].endswith('_idle.flac') else 'map'
    return 'declared'


def manifest():
    m = {'version':2,'gain':0.14,'recordedGain':round(0.32*CONFIG.get('gainScale',1),2),'families':json.loads((ROOT/'manifest.json').read_text()).get('families',{}),'packs':{},'engines':{},'builds':{},'credits':CONFIG['credits']}
    for key, cfg in CONFIG['packs'].items():
        states = {}
        for state, cid in cfg['states'].items():
            c = CONFIG['clips'][cid]
            states[state] = {'file':f'recorded/{cid}.ogg','ref':c['ref'],'firing':c['firing'],'credit':c['credit'],'clip':cid,'rpmMethod':rpm_method(c)}
        m['packs'][key] = {'id':key,'type':'recorded','seamless':True,'gain':round(cfg.get('gain',0.32)*CONFIG.get('gainScale',1),2),'synthGain':cfg.get('synthGain',CONFIG.get('synthGain',0.4)),'pitchMin':cfg.get('pitchMin',0.45),'pitchMax':cfg.get('pitchMax',2.4),'states':states}
    for key, (pack, fit) in CONFIG['engines'].items():
        m['engines'][key] = {'fit':fit,**({'pack':pack} if pack else {'synth':True})}
        if key in CONFIG['notes']: m['engines'][key]['note'] = CONFIG['notes'][key]
    for key, engine in CONFIG['builds'].items():
        base = m['engines'][str(engine)]; fit = 'related' if base['fit'] == 'exact' else base['fit']
        note = CONFIG.get('buildNote','')
        if base.get('note'): note = (note + ' ' + base['note']).strip()
        m['builds'][key] = {'engine':engine,'fit':fit,'note':note}
    return m


def credits():
    lines = ['# Real engine recording credits','','The project code remains MIT. The audio files below are separate works and retain the licenses shown. CC BY-SA derivatives are explicitly licensed under the same ShareAlike version. No third-party source code is imported.','','Each file is mono 48 kHz Opus at 64 kbps, about 2–4 seconds. Jx clips were already time-warped to steady RPM and looped by that project; we trim to its declared cycle, optionally shift the seam a few milliseconds, crossfade 8 ms, repeat to about three seconds and level-match to -19.2 dB RMS with a -1 dB peak ceiling. Redline windows are cut from the real recording at the RPM shown in its pinned map; Supercar WAVs are already pitch-flattened. The Supra idle is cut from the original Freesound preview at 31.5–34.5 s; its 1,290 RPM reference is inferred from the independently published 64.5 Hz firing map. No synthesized or AI-generated audio is included.','','Sources (pinned):']
    for key, source in CONFIG['sources'].items():
        lines.append(f"- `{key}`: https://github.com/{source['repo']}/tree/{source['commit']}/{source['path']}")
    lines.extend(['','| File | Recording / author | License | Source | RPM |','|---|---|---|---|---:|'])
    for key, c in CONFIG['clips'].items():
        credit = CONFIG['credits'][c['credit']]; urls = credit.get('urls',[credit['url']]); links = ' / '.join(f'[source {i+1}]({u})' for i,u in enumerate(urls)); license_url = LICENSE_URL.get(credit['license']); license_text = f"[{credit['license']}]({license_url})" if license_url else credit['license']
        lines.append(f"| `{key}.ogg` | {credit['title']} — {credit['author']} | {license_text} | {links} | {c['ref']} |")
    lines.extend(['','Supercar pack credits list all contributing recordings; each file is attributed to the complete pack list because the upstream pack does not identify which individual source supplied each band. Redline credits likewise list both recordings when the upstream pack combines them. The `fit` field in `manifest.json` distinguishes exact, related and stand-in mappings; it never claims that a stand-in is the selected engine.'])
    return '\n'.join(lines)+'\n'


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--sources',type=Path,default=Path(os.environ.get('FO_AUDIO_SOURCES',Path(tempfile.gettempdir())/'firing-order-sources'))); parser.add_argument('--ffmpeg',default=os.environ.get('FO_FFMPEG','ffmpeg')); parser.add_argument('--manifest-only',action='store_true'); args=parser.parse_args()
    if not shutil.which(args.ffmpeg) and not Path(args.ffmpeg).exists(): parser.error('FFmpeg with libopus is required')
    old = ROOT/'manifest.json'
    if not old.exists(): parser.error('existing manifest with procedural families is required')
    m = manifest(); old.write_text(format_manifest(m)); (ROOT/'CREDITS.md').write_text(credits())
    if args.manifest_only: return
    engine_fits = [v['fit'] for v in m['engines'].values()]; build_fits = [v['fit'] for v in m['builds'].values()]
    coverage = {'packs':len(m['packs']),'engines':{'total':len(engine_fits),'recorded':sum(x!='synth' for x in engine_fits),'exact':engine_fits.count('exact'),'related':engine_fits.count('related'),'stand-in':engine_fits.count('stand-in'),'synth':engine_fits.count('synth')},'builds':{'total':len(build_fits),'recorded':sum(x!='synth' for x in build_fits),'exact':build_fits.count('exact'),'related':build_fits.count('related'),'stand-in':build_fits.count('stand-in'),'synth':build_fits.count('synth')}}
    report = {'rate':RATE,'bitrate':64000,'channels':1,'coverage':coverage,'clips':{}}
    for cid, c in CONFIG['clips'].items():
        source = source_path(c['source'],c['file'],args.sources)
        x = decode(args.ffmpeg,source); start,length,overlap = clip_window(x,c); raw,repeats,stats=loop(x,start,length,overlap)
        dest=ROOT/'recorded'/f'{cid}.ogg'; encode(args.ffmpeg,raw,dest)
        data=dest.read_bytes(); report['clips'][cid]={'file':f'recorded/{cid}.ogg','source':c['source'],'sourceFile':c['file'],'credit':c['credit'],'ref':c['ref'],'firing':c['firing'],'rpmMethod':rpm_method(c),'window':[round(start/RATE,6),round((start+length)/RATE,6)],'repeats':repeats,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest(),**stats}
        print(f"{cid}: {stats['duration']:.3f}s {len(data)}B RMS {stats['rmsDb']} dB peak {stats['peakDb']} dB seam {stats['seamJumpDb']} dB")
    report['bytes']=sum(x['bytes'] for x in report['clips'].values()); report['count']=len(report['clips']); (ROOT/'recordings-report.json').write_text(json.dumps(report,indent=2)+'\n')

if __name__ == '__main__': main()
