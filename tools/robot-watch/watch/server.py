"""What Field may read. No address here changes anything or talks to the robot's movement. Nobody else gets an answer."""
import fcntl
import ipaddress
import json
import select
import socket
import struct
import termios
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import eye

MOST_VIEWERS = 8
GAP_S = .19  # at most five frames a second


def serve(hub, cfg):
    nets, places = [ipaddress.ip_network(n) for n in ['127.0.0.1', *cfg['only_from']]], threading.BoundedSemaphore(MOST_VIEWERS)

    class Field(BaseHTTPRequestHandler):
        timeout = 5  # for each read and write, so a reader that has gone away is not waited for
        wbufsize = 0

        def log_message(self, *a):
            pass

        def send(self, status, kind, body=None):
            self.send_response(status)
            for k, v in (('Content-Type', kind), ('Cache-Control', 'no-store'), ('Connection', 'close')) + ((('Content-Length', str(len(body))),) if body is not None else ()):
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body or b'')

        def say(self, status, words):
            self.send(status, 'application/json', json.dumps(words, separators=(',', ':')).encode())

        def do_GET(self):
            url = urlsplit(self.path)
            q = {k: v[0] for k, v in parse_qs(url.query).items()}
            if url.path == '/health':
                h = hub.health()
                return self.say(200 if h['ok'] else 503, h)
            if url.path == '/ask' and cfg.get('ask'):
                return self.say(200, hub.ask())
            if url.path != '/live' or q.get('camera') not in hub.cameras:
                return self.say(404, {'error': 'Not found'})
            if not places.acquire(blocking=False):
                return self.say(503, {'error': 'Too many connections'})
            try:
                self.live(hub.cameras[q['camera']], q.get('pictures') != '0')
            finally:
                places.release()

        def on_the_way(self):
            """How much of what was sent hasn't arrived yet."""
            return struct.unpack('i', fcntl.ioctl(self.connection, termios.TIOCOUTQ, bytes(4)))[0]

        def live(self, camera, pictures):
            """Frames until Field closes the connection. The camera is only read meanwhile."""
            self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            camera.watch(self, eye.PICTURES if pictures else eye.WORDS)
            try:
                self.send(200, 'application/octet-stream')
                last, sent, begun = 0, -1e9, time.monotonic()
                while not select.select([self.connection], [], [], 0)[0]:  # it says something or has gone
                    since = time.monotonic() - sent
                    if since < GAP_S:
                        time.sleep(GAP_S - since)
                        continue
                    if self.on_the_way():  # a slow reader gets fewer frames, not old ones
                        if time.monotonic() - max(sent, begun) > self.timeout:  # also the header takes a moment to a reader on another computer
                            return
                        time.sleep(.01)
                        continue
                    r, jpg = camera.next(last, pictures, .2)
                    if not jpg and (pictures or r['n'] == last) and time.monotonic() - sent < .75:  # nothing new: one frame a second says that the program lives
                        continue
                    words = json.dumps(hub.frame(camera, r, jpg), separators=(',', ':')).encode()
                    self.wfile.write(struct.pack('<II', len(words), len(jpg or b'')) + words + (jpg or b''))
                    last, sent = max(last, r['n']) if jpg or not pictures else last, time.monotonic()
            finally:
                camera.watch(self, eye.REST)

    class Only(ThreadingHTTPServer):
        daemon_threads = True

        def verify_request(self, request, who):
            return any(ipaddress.ip_address(who[0]) in n for n in nets) and threading.active_count() < 40

        def handle_error(self, request, who):  # a reader that goes away is not a fault
            pass

    Only((cfg.get('bind', '0.0.0.0'), cfg['port']), Field).serve_forever()
