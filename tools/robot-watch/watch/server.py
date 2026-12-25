"""The phone page. It only shows things: there is no address here that changes anything, and nothing here talks to the robot's movement."""
import hmac
import http.cookies
import json
import os
import re
import secrets
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))


def serve(app, port, code):
    wrong, key = [], secrets.token_urlsafe(32)  # the phone keeps this key, not the code; a restart asks for the code again

    class Page(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'
        timeout = 60

        def log_message(self, *a):
            pass

        def send(self, status, kind, body, extra=()):
            self.send_response(status)
            for k, v in (('Content-Type', kind), ('Content-Length', str(len(body))), ('Cache-Control', 'no-store'), ('X-Content-Type-Options', 'nosniff'),
                         ('Referrer-Policy', 'no-referrer'), ('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'")) + tuple(extra):
                self.send_header(k, v)
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(body)

        def allowed(self):
            c = http.cookies.SimpleCookie(self.headers.get('Cookie', '')).get('watch')
            return bool(c) and hmac.compare_digest(c.value.encode(), key.encode())

        def do_HEAD(self):
            self.do_GET()

        def do_GET(self):
            path, _, query = self.path.partition('?')
            if path == '/health':
                return self.send(200, 'application/json', json.dumps(app.health()).encode())
            m = re.match(r'code=([\w-]{1,64})$', query)
            if path == '/' and m:
                now = time.time()
                wrong[:] = [t for t in wrong if now - t < 60]
                if len(wrong) < 8 and hmac.compare_digest(m.group(1).encode(), code.encode()):
                    return self.send(303, 'text/plain', b'', (('Location', '/'), ('Set-Cookie', 'watch=%s; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200' % key)))
                wrong.append(now)
                time.sleep(1)
            if not self.allowed():
                with open(HERE + '/page/code.html', 'rb') as f:
                    return self.send(200 if path == '/' else 403, 'text/html; charset=utf-8', f.read())
            if path == '/':
                with open(HERE + '/page/index.html', 'rb') as f:
                    return self.send(200, 'text/html; charset=utf-8', f.read())
            if path == '/live.mjpg':
                return self.live()
            if path == '/events':
                return self.events()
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

        def stream(self, kind):
            self.close_connection = True
            self.send_response(200)
            self.send_header('Content-Type', kind)
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Connection', 'close')
            self.end_headers()

        def live(self):
            self.stream('multipart/x-mixed-replace; boundary=pic')
            seq = 0
            try:
                while True:
                    seq, jpg = app.next_picture(seq)
                    if jpg:
                        self.wfile.write(b'--pic\r\nContent-Type: image/jpeg\r\nContent-Length: %d\r\n\r\n' % len(jpg) + jpg + b'\r\n')
            except OSError:
                pass

        def events(self):
            self.stream('text/event-stream')
            last = None
            try:
                while True:
                    s = json.dumps(app.state(), separators=(',', ':'))
                    self.wfile.write(('data: %s\n\n' % s if s != last else 'event: tick\ndata: 0\n\n').encode())
                    self.wfile.flush()
                    last = s
                    time.sleep(.5)
            except OSError:
                pass

    s = ThreadingHTTPServer(('0.0.0.0', port), Page)
    s.daemon_threads = True
    s.serve_forever()
