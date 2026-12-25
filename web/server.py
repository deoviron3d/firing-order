#!/usr/bin/env python3
"""Static preview server with cross-origin isolation for WASM threads."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cross-Origin-Resource-Policy', 'cross-origin')
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

if __name__ == '__main__':
    p = argparse.ArgumentParser(); p.add_argument('--port', type=int, default=4173); p.add_argument('--host', default='0.0.0.0')
    args = p.parse_args(); root = Path(__file__).resolve().parent
    ThreadingHTTPServer((args.host, args.port), partial(Handler, directory=str(root))).serve_forever()
