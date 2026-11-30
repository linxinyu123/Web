"""Start the local, offline-capable PDF workspace. No third-party dependencies."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen
from email.utils import formatdate, parsedate_to_datetime
import argparse
import gzip
import threading
import webbrowser

ROOT = Path(__file__).resolve().parent

COMPRESSIBLE = {'.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.map', '.bcmap', '.pfb', '.ttf', '.icc'}
LONG_CACHE = ('/vendor/', '/fonts/')
_gzip_cache = {}

def gzipped(path, stat):
    """Compress once per file version; later requests reuse the bytes."""
    key = (str(path), stat.st_mtime_ns, stat.st_size)
    if key not in _gzip_cache:
        _gzip_cache[key] = gzip.compress(path.read_bytes(), 6, mtime=0)
    return _gzip_cache[key]

class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        self.serve(head=False)

    def do_HEAD(self):
        self.serve(head=True)

    def serve(self, head):
        from urllib.parse import unquote, urlsplit
        url_path = unquote(urlsplit(self.path).path)
        parts = Path(url_path).parts
        if any(part.startswith('.') for part in parts if part not in ('/', '\\')):
            self.send_error(404); return
        file = Path(self.translate_path(self.path))
        if file.is_dir():
            file = file / 'index.html'
        accepts_gzip = 'gzip' in self.headers.get('Accept-Encoding', '')
        if not (accepts_gzip and file.is_file() and file.suffix.lower() in COMPRESSIBLE):
            return super().do_HEAD() if head else super().do_GET()
        stat = file.stat()
        last_modified = formatdate(stat.st_mtime, usegmt=True)
        since = self.headers.get('If-Modified-Since')
        if since:
            try:
                if int(stat.st_mtime) <= parsedate_to_datetime(since).timestamp():
                    self.send_response(304); self.send_header('Last-Modified', last_modified); self.send_header('Vary', 'Accept-Encoding'); self.end_headers(); return
            except (TypeError, ValueError, OverflowError):
                pass
        body = gzipped(file, stat)
        self.send_response(200)
        self.send_header('Content-Type', self.guess_type(str(file)))
        self.send_header('Content-Encoding', 'gzip')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Last-Modified', last_modified)
        self.send_header('Vary', 'Accept-Encoding')
        self.end_headers()
        if not head:
            self.wfile.write(body)

    def list_directory(self, path):
        self.send_error(404)

    def end_headers(self):
        self.send_header('X-Content-Type-Options', 'nosniff')
        # Engine, fonts and CMaps are versioned with the app and large: cache them; always revalidate the app shell.
        path = self.path.split('?', 1)[0]
        self.send_header('Cache-Control', 'public, max-age=604800' if path.startswith(LONG_CACHE) else 'no-cache')
        super().end_headers()

def main():
    parser = argparse.ArgumentParser(description='对读 PDF 工作空间')
    parser.add_argument('--port', type=int, default=4173)
    parser.add_argument('--no-open', action='store_true')
    options = parser.parse_args()
    url = f'http://127.0.0.1:{options.port}/'
    try:
        server = ThreadingHTTPServer(('127.0.0.1', options.port), partial(Handler, directory=str(ROOT)))
    except OSError as error:
        try:
            with urlopen(url, timeout=2) as response:
                existing = response.read()
            if '对读 · PDF 工作空间'.encode() not in existing:
                raise error
            print(f'Workspace is already running: {url}')
            if not options.no_open: webbrowser.open(url)
            return
        except Exception:
            raise SystemExit(f'Port {options.port} is in use. Try: python serve.py --port 4174') from None
    print(f'PDF Workspace: {url}\nPress Ctrl+C to stop. Files stay in this browser.')
    if not options.no_open:
        threading.Timer(.4, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()

if __name__ == '__main__': main()
