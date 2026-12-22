"""Stands in for the robot's front and rear cameras: RTSP on port 8554 of AOS, /video1 and /video2.

Repeats a short H.265 test picture over RTSP inside TCP, the way Field's FFmpeg asks for it.
"""
import socketserver
import struct
import threading
import time
from pathlib import Path

FPS = 15
FOLDER = Path('/opt/robot-sim/video')
VIEWS = {'video1': 'front', 'video2': 'rear'}


def pictures(path):
    """Splits an H.265 file into pictures, each a list of units without their start codes."""
    data = path.read_bytes().replace(b'\0\0\0\1', b'\0\0\1')
    groups, held = [], []
    for unit in data.split(b'\0\0\1')[1:]:
        kind = unit[0] >> 1 & 0x3F
        if kind != 35:  # access unit delimiter
            held.append(unit)
        if kind < 32:
            groups.append(held)
            held = []
    return groups


def packets(units, limit=1300):
    """RTP payloads for one picture (RFC 7798), with a mark on the last one."""
    out = []
    for unit in units:
        if len(unit) <= limit:
            out.append(unit)
            continue
        kind, body = unit[0] >> 1 & 0x3F, unit[2:]
        head = bytes([unit[0] & 0x81 | 49 << 1, unit[1]])
        for at in range(0, len(body), limit):
            flags = (0x80 if at == 0 else 0) | (0x40 if at + limit >= len(body) else 0)
            out.append(head + bytes([flags | kind]) + body[at:at + limit])
    return [(p, i == len(out) - 1) for i, p in enumerate(out)]


class Rtsp(socketserver.StreamRequestHandler):
    def handle(self):
        self.writing, self.stop = threading.Lock(), threading.Event()
        try:
            while True:
                first = self.rfile.read(1)
                if not first:
                    return
                if first == b'$':  # reports from the viewer
                    self.rfile.read(struct.unpack('>xH', self.rfile.read(3))[0])
                    continue
                lines = [first + self.rfile.readline()]
                while lines[-1].strip():
                    lines.append(self.rfile.readline())
                if not self.request_(lines):
                    return
        except (OSError, struct.error):
            pass
        finally:
            self.stop.set()

    def request_(self, lines):
        method, url = lines[0].decode('latin1').split()[:2]
        head = dict(line.decode('latin1').strip().split(': ', 1) for line in lines[1:] if b': ' in line)
        name = next((v for v in VIEWS if '/' + v in url), None)
        if not name or not self.server.settings[VIEWS[name]]:
            self.reply(head, '404 Not Found')
            return False
        extra, body = [], ''
        if method == 'OPTIONS':
            extra = ['Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN, GET_PARAMETER']
        elif method == 'DESCRIBE':
            body = ('v=0\r\no=- 0 0 IN IP4 0.0.0.0\r\ns=robot-sim\r\nc=IN IP4 0.0.0.0\r\nt=0 0\r\n'
                    'm=video 0 RTP/AVP 96\r\na=rtpmap:96 H265/90000\r\na=control:track1\r\n')
            extra = ['Content-Type: application/sdp', 'Content-Base: ' + url.rstrip('/') + '/']
        elif method == 'SETUP':
            if 'TCP' not in head.get('Transport', ''):
                self.reply(head, '461 Unsupported Transport')
                return True
            extra = ['Transport: RTP/AVP/TCP;unicast;interleaved=0-1', 'Session: 1']
        elif method == 'PLAY':
            extra = ['Session: 1']
        self.reply(head, '200 OK', extra, body)
        if method == 'PLAY':
            threading.Thread(target=self.play, args=(VIEWS[name],), daemon=True).start()
        return method != 'TEARDOWN'

    def reply(self, head, status, extra=(), body=''):
        lines = ['RTSP/1.0 ' + status, 'CSeq: ' + head.get('CSeq', '0'), *extra]
        if body:
            lines.append('Content-Length: %d' % len(body))
        with self.writing:
            self.wfile.write(('\r\n'.join(lines) + '\r\n\r\n' + body).encode())

    def play(self, view):
        groups, number, count, began = self.server.pictures[view], 0, 0, time.monotonic()
        try:
            while not self.stop.is_set() and self.server.settings[view]:
                for payload, last in packets(groups[count % len(groups)]):
                    head = struct.pack('>BBHII', 0x80, 96 | (0x80 if last else 0), number & 0xFFFF,
                                       count * 90000 // FPS & 0xFFFFFFFF, 0x360)
                    with self.writing:
                        self.wfile.write(struct.pack('>cBH', b'$', 0, len(head) + len(payload)) + head + payload)
                    number += 1
                count += 1
                time.sleep(max(0, began + count / FPS - time.monotonic()))
            self.connection.close()
        except (OSError, ValueError):
            pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = daemon_threads = True


def server(settings):
    out = Server(('', 8554), Rtsp)
    out.settings = settings
    out.pictures = {view: pictures(FOLDER / (view + '.h265')) for view in VIEWS.values()}
    return out
