#!/usr/bin/python3
"""Stands in for the program on GOS that watches the front camera. Field asks it before each point.

Field must live with every answer, so most of this file is wrong answers. The control address is for the simulator's
tests and page.
"""
import gzip
import itertools
import json
import os
import random
import socketserver
import struct
import sys
import threading
import time
from http.server import ThreadingHTTPServer
from socket import SO_LINGER, SOL_SOCKET

from x5 import handler

FIELD = sys.argv[1]  # the address of the computer that Field runs on
settings = dict(
    says='none',  # slower, wait, clear or none
    fault='',  # one of FAULTS, or "mixed" for all of them in turn
    delay_ms=0,
)
state = dict(name='', picture=0)
lock = threading.Lock()
asked = []


def restart():
    state.update(name=os.urandom(6).hex(), picture=0)


def answer(**more):
    with lock:
        state['picture'] += 1
        said = {'answer': settings['says'], 'name': state['name'], 'picture': state['picture'], 'age_ms': 180}
    return json.dumps(dict(said, **more)).encode()


def http(body, code='200 OK', *more):
    head = [f'HTTP/1.1 {code}', 'Content-Type: application/json', f'Content-Length: {len(body)}', 'Connection: close',
            *more]
    return '\r\n'.join(head).encode() + b'\r\n\r\n' + body


def slowly(send, data):
    for i in range(len(data)):
        send(data[i:i + 1])
        time.sleep(0.02)


def endless(send):
    send(b'HTTP/1.1 200 OK\r\n\r\n')
    for _ in range(100000):
        send(b'x' * 1000)


def late(send, seconds=0.35):
    time.sleep(seconds)
    send(http(answer()))


# Every one of these must count as no answer
FAULTS = {
    'silent': lambda send: time.sleep(5),
    'late': late,
    'very late': lambda send: late(send, 4),
    'letter by letter': lambda send: slowly(send, http(answer())),
    'endless': endless,
    'too long': lambda send: send(http(answer(more='x' * 2000))),
    'long header': lambda send: send(http(answer(), '200 OK', 'More: ' + 'x' * 5000)),
    'closed at once': lambda send: None,
    'cut off': lambda send: send(http(answer())[:-20]),
    'redirect': lambda send: send(http(answer(), '302 Found', f'Location: http://{FIELD}:8091/ask')),
    'error page': lambda send: send(http(answer(), '500 Internal Server Error')),
    'compressed': lambda send: send(http(gzip.compress(answer()), '200 OK', 'Content-Encoding: gzip')),
    'not HTTP': lambda send: send(os.urandom(300)),
    'random bytes': lambda send: send(http(os.urandom(random.randrange(900)))),
    'other word': lambda send: send(http(answer(answer=random.choice(['stop', 'faster', 'Slower', 'slower ', '', 1])))),
    'other shape': lambda send: send(http(random.choice([b'"slower"', b'["slower"]', b'null', b'{}', b'slower']))),
    'list as answer': lambda send: send(http(answer(answer=['slower']))),
    'old picture': lambda send: send(http(answer(age_ms=random.choice([1000, 60000, 1e300])))),
    'odd age': lambda send: send(http(answer(age_ms=random.choice([-1, '180', None, True])))),
    'same picture again': lambda send: send(http(answer(picture=0))),
    'odd picture': lambda send: send(http(answer(picture=random.choice([1.5, -1, '7', None, 2 ** 70])))),
    'odd name': lambda send: send(http(answer(name=random.choice(['', 'short', 'x' * 41, 'has space', None, 7])))),
}
# As the first answer of a route, any picture is new
turn = itertools.cycle(f for f in FAULTS if f != 'same picture again')


class Ask(socketserver.BaseRequestHandler):
    def handle(self):
        # The real one answers no other computer either
        if self.client_address[0] != FIELD:
            return
        head = b''
        try:
            while b'\r\n\r\n' not in head:
                data = self.request.recv(4096)
                if not data:
                    return
                head += data
            fault = settings['fault']
            fault = next(turn) if fault == 'mixed' else fault
            asked.append({'t': time.time(), 'line': head.split(b'\r\n')[0].decode(), 'fault': fault})
            time.sleep(settings['delay_ms'] / 1000)
            if fault:
                if fault == 'closed at once':
                    self.request.setsockopt(SOL_SOCKET, SO_LINGER, struct.pack('ii', 1, 0))
                return FAULTS[fault](self.request.sendall)
            self.request.sendall(http(answer()))
        except OSError:
            pass  # Field does not wait for ever


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = daemon_threads = True


def control(path, body):
    if path == '/restart':
        restart()
    if path.startswith('/asked/'):  # the questions after this number
        return asked[int(path[7:]):]
    for key, value in body.items():
        if key not in settings or key == 'fault' and value not in ('', 'mixed', *FAULTS):
            raise ValueError(f'Unknown setting {key} {value}')
        settings[key] = value
    return {'settings': settings, 'faults': list(FAULTS), 'asked': len(asked)}


if __name__ == '__main__':
    restart()
    threading.Thread(target=Server(('', 8091), Ask).serve_forever, daemon=True).start()
    ThreadingHTTPServer(('', 9101), handler(control)).serve_forever()
