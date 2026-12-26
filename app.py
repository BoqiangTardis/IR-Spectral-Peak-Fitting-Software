"""IRFit. Local-only browser front end, no external services or file writes."""
import os
for name in ("OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "OMP_NUM_THREADS"):
    os.environ[name] = '1'

import argparse
import json
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
import secrets
import sys
import subprocess
import threading
import time
import traceback
import webbrowser

import numpy as np
import dataio
import engine
from reports import report

ROOT = Path(__file__).resolve().parent/'web'


def default_library():
    # Optional local setting: one line with the folder of historical workbooks.
    # library.txt is ignored by git and left out of shared builds.
    try:
        name = os.getenv("IRFIT_LIBRARY") or (ROOT.parent/'library.txt').read_text(encoding='utf-8-sig').strip()
    except OSError:
        name = ''
    return Path(name) if name else None


LIBRARY = default_library()
ASSETS = {'': ('index.html', 'text/html'), 'app.css': ('app.css', 'text/css'), 'analysis.css': ('analysis.css', 'text/css'),
          'compare.css': ('compare.css', 'text/css'), 'raw.css': ('raw.css', 'text/css'), 'mapping.css': ('mapping.css', 'text/css'),
          'THIRD_PARTY_NOTICES.txt': ('THIRD_PARTY_NOTICES.txt', 'text/plain'),
          **{f+'.js': (f+'.js', 'application/javascript') for f in ['app', 'plots', 'icons', 'analysis', 'compare', 'raw', 'parameters', 'mapping']}}


def catalog():
    if LIBRARY is None:
        return []
    try:
        return sorted((p for p in LIBRARY.glob('*.xlsx') if p.is_file() and not p.name.startswith('~$')),
                      key=lambda p: p.name.lower())
    except OSError:
        return []


def encode(o):
    if isinstance(o, np.ndarray):
        return o.tolist()
    if isinstance(o, np.generic):
        return o.item()
    raise TypeError(f'Unexpected type {type(o)}')


def handle(action, data):
    if action == 'library':
        return [p.name for p in catalog()]
    if action == 'open':
        if not data.get('name'):
            return dataio.demo()
        path = next((p for p in catalog() if p.name == data['name']), None)
        if path is None:
            raise ValueError('无法读取该文件，可点击导入直接选择文件。')
        return dataio.load(path, data.get('options'))
    if action == 'upload':
        return dataio.upload(data)
    if action == 'report':
        return report(data['project'], data.get('group', 0))
    if action == 'compare':
        curves = []
        for spectrum in data['spectra']:
            result = engine.evaluate(spectrum)
            curves.append({k: result[k] for k in ('fitY', 'corrected', 'residual')})
        return {'curves': curves}
    if action in ('estimate', 'fit', 'eval', 'auto'):
        series = data['spectra']
        idx = int(data['index'])
        reports = None
        if action == 'auto':
            reports = engine.auto_fit(series, data['mode'], idx, int(data.get('count', 0)),
                                      data.get('model','gauss'), min(3000,max(10,int(data.get('maxSteps',500)))))
        if action == 'fit':
            reports = engine.solve(series, data['mode'], idx, data.get('background', False),
                                   min(3000, max(10, int(data.get('maxSteps', 500)))))
        if action == 'estimate':
            if data['mode'] != 'single' and not any(s.get('enabled') for s in series):
                raise ValueError('请先在左侧勾选光谱。')
            for i, spec in enumerate(series):
                if i == idx and data['mode']=='single' or data['mode']!='single' and spec['enabled']:
                    engine.estimate(spec, min(16,max(1,int(data['count']))), data['model'])
        details, metrics = {}, []
        for i, spec in enumerate(series):
            results = engine.evaluate(spec)
            metrics.append({k:v for k,v in results.items() if k not in ['base','fitY','residual','peaks','parts','corrected']})
            if i == idx:
                details = results
        return {'details':details, 'metrics':metrics, 'reports':reports,
                'changes':[ {k:v for k,v in s.items() if k not in ['x','y']} for s in series] if action!='eval' else None}
    if action == 'ping':
        return True
    raise ValueError("未知操作。")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, body, mime, code=200):
        self.send_response(code)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
        self.end_headers()
        self.wfile.write(body)

    def valid(self):
        return self.headers.get('Host') == self.server.host and self.path.startswith(self.server.prefix)

    def do_GET(self):
        key = self.path[len(self.server.prefix):]
        if not self.valid() or key not in ASSETS:
            self.send_error(404)
            return
        filename, mime = ASSETS[key]
        if not (ROOT/filename).is_file() and key == 'THIRD_PARTY_NOTICES.txt':
            filename = 'icons-LICENSE.txt'
        self.send((ROOT/filename).read_bytes(), mime+'; charset=utf-8')

    def do_POST(self):
        if (not self.valid() or self.headers.get('Origin') != 'http://'+self.server.host
                or self.headers.get('Content-Type') != 'application/json'):
            self.send_error(403)
            return
        self.server.last = time.monotonic()
        self.server.busy += 1
        try:
            size = int(self.headers['Content-Length'])
            if size > 90_000_000:
                raise ValueError("单次请求过大，请分批导入。")
            data = json.loads(self.rfile.read(size))
            action = self.path[len(self.server.prefix):]
            result = handle(action, data)
            if isinstance(result, bytes):
                self.send(result, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
            else:
                self.send(json.dumps(result, default=encode, allow_nan=False, ensure_ascii=False,
                                     separators=(',', ':')).encode(), 'application/json')
        except (ConnectionAbortedError, BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:
            if sys.stderr:
                traceback.print_exc()
            self.send(json.dumps({'error': str(exc) or '读取失败，请检查数据格式。'}).encode(), 'application/json', 400)
        finally:
            self.server.busy -= 1
            self.server.last = time.monotonic()


def start():
    opts = argparse.ArgumentParser()
    opts.add_argument('--no-browser', action='store_true')
    opts.add_argument('--port', type=int, default=0)
    opts.add_argument('--ready-file', type=Path)
    opts.add_argument('--library', type=Path)
    args = opts.parse_args()
    if args.library:
        global LIBRARY
        LIBRARY = args.library
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    server.host = '127.0.0.1:'+str(server.server_port)
    server.prefix = '/'+secrets.token_urlsafe(18)+'/'
    url = 'http://'+server.host+server.prefix
    if sys.stdout:
        print(url, flush=True)
    if args.ready_file:
        with args.ready_file.open('x', encoding='utf-8') as dest:
            dest.write(url)
    server.last, server.busy = time.monotonic(), 0
    if not args.no_browser:
        edge = Path(os.environ.get('ProgramFiles(x86)', ''))/'Microsoft/Edge/Application/msedge.exe'
        if edge.is_file():
            try:
                subprocess.Popen([str(edge), '--app='+url, '--window-size=1520,980'])
            except OSError:
                webbrowser.open(url)
        else:
            webbrowser.open(url)
        def watch():
            while True:
                time.sleep(20)
                if not server.busy and time.monotonic()-server.last > 180:
                    server.shutdown()
                    return
        threading.Thread(target=watch, daemon=True).start()
    with server:
        server.serve_forever()


if __name__ == '__main__':
    try:
        start()
    except Exception as err:
        if sys.stderr:
            raise
        if os.name == 'nt':
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, str(err), "IRFit", 16)

