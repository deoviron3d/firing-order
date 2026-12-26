#!/usr/bin/env python3
"""Generate the optional, original procedural texture packs (not field recordings).
Requires FFmpeg with libopus only to regenerate; the web runtime needs none.
"""
import argparse
import array
import concurrent.futures
import math
import os
from pathlib import Path
import random
import shutil
import struct
import subprocess
import sys

RATE = 48000
SECONDS = 3
STATES = ('idle', 'low', 'mid', 'high', 'full', 'lift')
FAMILIES = {
    'v8': (4, (850, 1600, 2800, 4200, 5200, 3600), 0.85, 0.035),
    'honda4': (2, (900, 1800, 3200, 5200, 7000, 4200), 1.25, 0.045),
    'turbo': (3, (900, 1800, 3000, 4500, 5800, 3600), 1.08, 0.075),
    'supercharged': (4, (800, 1600, 2800, 4000, 5200, 3400), 0.95, 0.055),
    'four': (2, (950, 1800, 3200, 4800, 6200, 3800), 1.05, 0.045),
    'multi': (3, (850, 1800, 3000, 4500, 6200, 3600), 1.0, 0.035),
    'diesel': (3, (700, 1300, 2100, 3000, 4000, 2500), 0.68, 0.065),
    'rotary': (2, (900, 2000, 3500, 5200, 7000, 4200), 1.15, 0.055),
}


def wav(samples):
    data = array.array('h', (max(-32767, min(32767, int(x * 32767))) for x in samples))
    if sys.byteorder != 'little':
        data.byteswap()
    raw = data.tobytes()
    return struct.pack('<4sI4s4sIHHIIHH4sI', b'RIFF', 36 + len(raw), b'WAVE', b'fmt ', 16, 1, 1, RATE, RATE * 2, 2, 16, b'data', len(raw)) + raw


def texture(family, state, firings, refs, brightness, air):
    index = STATES.index(state)
    rpm = refs[index]
    n = RATE * SECONDS
    cycles = round(rpm / 60 * firings * SECONDS)
    hz = cycles / SECONDS
    rng = random.Random(1000 + sum(ord(c) for c in family) * 31 + index * 7919)
    noise = [rng.uniform(-1, 1) for _ in range(n)]
    overlap = int(RATE * 0.08)
    for i in range(overlap):
        a = i / (overlap - 1)
        fade = a * a * (3 - 2 * a)
        noise[i] = noise[i] * fade + noise[n - overlap + i] * (1 - fade)
    out = []
    seed = sum(ord(c) for c in family) * 0.013
    for i in range(n):
        phase = i * hz / RATE
        p = phase % 1
        pulse = math.exp(-((p - 0.12) / 0.11) ** 2) + 0.62 * math.exp(-((p - 0.58) / 0.16) ** 2)
        if family == 'v8':
            pulse += 0.22 * math.sin(2 * math.pi * (phase * 0.5 + 0.13))
        if family == 'rotary':
            pulse += 0.25 * math.sin(2 * math.pi * (phase * 0.5 + 0.3))
        y = 0
        for h in range(1, 15):
            amp = (0.19 / (h ** (1.08 if family in ('v8', 'diesel') else 0.92))) * (1 + 0.28 * math.sin(h * 1.7 + seed))
            amp *= 1 + (0.35 if state in ('high', 'full') else 0.08) * min(1, h / 8)
            if family == 'honda4':
                amp *= 1 + 0.18 * (h % 3 == 0)
            y += math.sin(2 * math.pi * phase * h + seed * h) * amp
        y *= 0.52 + 0.48 * pulse
        if state == 'lift':
            y *= 0.78 + 0.18 * math.sin(2 * math.pi * phase * 0.5)
        if state == 'full':
            y *= 1.12
        if family == 'diesel':
            y += 0.10 * math.sin(2 * math.pi * phase * 7.0) * pulse
        if family == 'supercharged':
            y += 0.025 * math.sin(2 * math.pi * phase * 3.1) * (0.4 + index * 0.12)
        y += noise[i] * air * (0.35 + index * 0.13) * (0.6 + 0.4 * pulse)
        y *= 0.21 * brightness * (0.72 + index * 0.065)
        out.append(y)
    return wav(out)


def encode(job):
    ffmpeg, root, family, state, spec = job
    path = root / family / (state + '.ogg')
    path.parent.mkdir(parents=True, exist_ok=True)
    data = texture(family, state, *spec)
    subprocess.run([ffmpeg, '-v', 'error', '-y', '-f', 'wav', '-i', 'pipe:0', '-c:a', 'libopus', '-b:a', '64k', '-vbr', 'off', '-application', 'audio', '-ar', str(RATE), '-ac', '1', '-f', 'ogg', str(path)], input=data, check=True)
    return path.stat().st_size


def main():
    p = argparse.ArgumentParser(); p.add_argument('--ffmpeg', default=os.environ.get('FFMPEG', 'ffmpeg')); p.add_argument('--out', type=Path, default=Path(__file__).parent / 'packs'); args = p.parse_args()
    if not shutil.which(args.ffmpeg) and not Path(args.ffmpeg).exists():
        p.error('FFmpeg with libopus is required; pass --ffmpeg /path/to/ffmpeg')
    jobs = [(args.ffmpeg, args.out, family, state, spec) for family, spec in FAMILIES.items() for state in STATES]
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        sizes = list(pool.map(encode, jobs))
    print(f'{len(sizes)} mono Opus loops, {sum(sizes):,} bytes total; {max(sizes):,} bytes largest')


if __name__ == '__main__':
    main()
