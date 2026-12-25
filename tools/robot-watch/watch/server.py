"""The phone page, and the answer that Field may read. Both only show things: no address here changes anything or talks to the robot's movement."""
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

HERE = os.path.dirname(os.path.abspath(__file__))


def phone_key(folder, code):
    """The phone keeps this key, not the code. It outlives a restart, and a new code makes every old key useless."""
    path = os.path.join(folder, 'page.key')
    if not os.path.exists(path):
        with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'wb') as f:
            f.write(secrets.token_bytes(32))
    with open(path, 'rb') as f:
        return hmac.new(f.read(), code.encode(), hashlib.sha256).hexdigest()


def serve(app, port, code):
    wrong, key = {}, phone_key(app.store.dir, code)

    class Page(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'
        timeout = 15

        def log_message(self, *a):
            pass

        def send(self, status, kind, body, extra=()):
            self.send_response(status)
            for k, v in (('Content-Type', kind), ('Content-Length', str(len(body))), ('Cache-Control', 'no-store'), ('X-Content-Type-Options', 'nosniff'), ('Referrer-Policy', 'no-referrer'),
                         ('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")) + tuple(extra):
                self.send_header(k, v)
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(body)

        def allowed(self):
            c = re.search(r'(?:^|;\s*)watch=(\w+)', self.headers.get('Cookie', ''))
            return bool(c) and hmac.compare_digest(c.group(1), key)

        def ask_code(self, status, why=''):
            with open(HERE + '/page/code.html', encoding='utf-8') as f:
                self.send(status, 'text/html; charset=utf-8', f.read().replace('<!--why-->', '<p class="why" role="alert">%s</p>' % why if why else '').encode())

        def do_HEAD(self):
            self.do_GET()

        def do_POST(self):
            n = int(self.headers.get('Content-Length') or 0) if (self.headers.get('Content-Length') or '0').isdigit() else 0
            if self.path != '/' or not 0 < n < 1000:
                self.close_connection = True
                return self.send(404, 'text/plain', b'Not found')
            given, who, now = parse_qs(self.rfile.read(n).decode('utf-8', 'replace')).get('code', [''])[0].strip(), self.client_address[0], time.monotonic()
            for k in [k for k, v in wrong.items() if now - v[-1] > 60]:
                wrong.pop(k, None)
            tries = [t for t in wrong.get(who, []) if now - t < 60]
            if len(tries) >= 8:
                return self.ask_code(429, 'Too many wrong codes. Wait a minute, then try again.')
            if hmac.compare_digest(given.encode(), code.encode()):
                wrong.pop(who, None)
                return self.send(303, 'text/plain', b'', (('Location', '/'), ('Set-Cookie', 'watch=%s; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200' % key)))
            wrong[who] = tries + [now]
            time.sleep(1)
            self.ask_code(403, 'That code is not right.')

        def do_GET(self):
            path, _, query = self.path.partition('?')
            if path == '/health':
                h = app.health()
                return self.send(200 if h['ok'] else 503, 'application/json', json.dumps(h).encode())
            if not self.allowed():
                return self.ask_code(200) if path == '/' else self.send(403, 'text/plain', b'Enter the access code first')
            if path == '/':
                with open(HERE + '/page/index.html', 'rb') as f:
                    return self.send(200, 'text/html; charset=utf-8', f.read())
            if path == '/state':
                return self.send(200, 'application/json', json.dumps(app.state(), separators=(',', ':')).encode())
            if path == '/live.jpg':  # one picture for each question, so old pictures can't pile up on a slow connection
                m = re.match(r'after=(\d{1,15})$', query)
                no, age, jpg = app.next_picture(int(m.group(1)) if m else -1)
                return self.send(200, 'image/jpeg', jpg, (('X-Picture', str(no)), ('X-Age-Ms', str(int(age * 1000))))) if jpg else self.send(204, 'text/plain', b'')
            m = re.match(r'/alerts/([\w-]{1,40})/(photo\.jpg|clip\.mp4)$', path)
            if m:
                return self.file(os.path.join(app.store.dir, m.group(1), m.group(2)), 'image/jpeg' if m.group(2) == 'photo.jpg' else 'video/mp4')
            self.send(404, 'text/plain', b'Not found')

        def file(self, path, kind):
            try:
                with open(path, 'rb') as f:
                    data = f.read()
            except OSError:
                return self.send(404, 'text/plain', b'Not found')
            r = re.match(r'bytes=(\d+)-(\d*)$', self.headers.get('Range', ''))  # phones ask for video in pieces
            if r and int(r.group(1)) < len(data):
                a, b = int(r.group(1)), min(int(r.group(2) or len(data) - 1), len(data) - 1)
                return self.send(206, kind, data[a:b + 1], (('Accept-Ranges', 'bytes'), ('Content-Range', 'bytes %d-%d/%d' % (a, b, len(data)))))
            self.send(200, kind, data, (('Accept-Ranges', 'bytes'),))

    s = Quiet(('0.0.0.0', port), Page)
    s.serve_forever()


class Quiet(ThreadingHTTPServer):
    daemon_threads = True

    def verify_request(self, request, who):  # so nobody can use up the robot's memory with empty connections
        return threading.active_count() < 80

    def handle_error(self, request, who):  # a phone that walks away is not a fault
        pass


def answer_field(app, port, only_from):
    """GET /ask, a port of its own. Field reads it just before it sends a point. It says what the camera sees and commands nothing."""
    nets = [ipaddress.ip_network(n) for n in only_from]

    class Ask(BaseHTTPRequestHandler):
        timeout = 2

        def log_message(self, *a):
            pass

        def do_GET(self):
            body = json.dumps(app.for_field(), separators=(',', ':')).encode() if self.path == '/ask' else b'{}'
            self.send_response(200 if self.path == '/ask' else 404)
            for k, v in (('Content-Type', 'application/json'), ('Content-Length', str(len(body))), ('Cache-Control', 'no-store'), ('Connection', 'close')):
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

    class Only(Quiet):
        def verify_request(self, request, who):
            return any(ipaddress.ip_address(who[0]) in n for n in nets)

    threading.Thread(target=Only(('0.0.0.0', port), Ask).serve_forever, daemon=True).start()
