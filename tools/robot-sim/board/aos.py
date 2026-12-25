#!/usr/bin/python3
"""Stands in for the M20's motion computer (AOS): the inspection protocol, the two robot cameras and the walking.

The protocol follows chapter 1 of the vendor's Software Development Guide V1.3.1 and is written from that guide, not
from Field's own code, so a mistake in Field's encoding shows up here. Where the guide says nothing, the comment
starts with "Guess". JSON messages only.

The control address is for the simulator's tests and page. The real robot has nothing like it.
"""
import json
import math
import socket
import socketserver
import struct
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import cameras
import world

SYNC = b'\xeb\x91\xeb\x90'
SPEED = {0: 0.8, 1: 0.5, 2: 1.2}  # Guess: metres per second for normal, low and high
TICK = 0.05
OK, ARRIVED, CANCELLED = 0, 0x2300, 0x2302
SOFT_STOPPED, LOW_BATTERY, NO_LOCATION, WRONG_MODE = 0xA301, 0xA302, 0xA313, 0xA328
BUSY, STUCK, NO_PLAN, IN_OBSTACLE = 0xA341, 0xA34B, 0xA40B, 0xA40C
IDLE, NAVIGATING, COMPLETE = 0, 3, 4

lock = threading.RLock()
robot = dict(x=0.0, y=0.0, yaw=0.0, mode=0, soft_stop=False, located=True, relocation=1, drive=False,
             point=0, status=IDLE, error=OK)
# Everything the tests and the page can change
settings = dict(
    link='ok',  # ok, closed (connections drop) or silent (connected, but no answers)
    blocked=False,  # something stands in the way
    stuck_s=20,  # Guess: how long the robot waits at an obstacle before it gives up
    lost_s=30,  # the guide: "Location abnormal (over 30s)"
    battery=80,
    speed=1.0,  # makes a test shorter
    late_ids=False,  # some firmware answers an arrival with a new message number
    front=True, rear=True,
    map_jump=False,  # the next map gets a tracking jump
    map_dies=False,  # mapping ends by itself after a few seconds
)
task = None
clients = set()
# What the robot was told to do, in order. Questions are left out.
commands = []


def angle(a):
    return math.atan2(math.sin(a), math.cos(a))


class Task:
    def __init__(self, items, reply):
        self.value = int(items.get('Value', 0))
        self.x, self.y, self.yaw = float(items['PosX']), float(items['PosY']), float(items.get('AngleYaw', 0))
        self.speed = SPEED.get(items.get('Speed'), SPEED[0])
        self.kind = items.get('PointInfo', 0)
        self.auto = items.get('NavMode') == 1
        self.reply = reply
        self.stuck = self.lost = None


def end(code):
    global task
    done, task = task, None
    robot.update(status=COMPLETE if code == ARRIVED else IDLE, error=code)
    if done:
        done.reply({'Value': done.value, 'Status': robot['status'], 'ErrorCode': code})


def step(tx, ty, speed):
    """One tick towards a spot. True when it is reached."""
    dx, dy = tx - robot['x'], ty - robot['y']
    left, reach = math.hypot(dx, dy), speed * settings['speed'] * TICK
    if left <= reach:
        robot.update(x=tx, y=ty)
        return True
    robot.update(x=robot['x'] + dx / left * reach, y=robot['y'] + dy / left * reach, yaw=math.atan2(dy, dx))
    return False


def walk():
    leg = 0
    while True:
        time.sleep(TICK)
        with lock:
            now = time.monotonic()
            if robot['drive']:
                if step(*world.LOOP[leg % len(world.LOOP)], SPEED[0]):
                    leg += 1
                continue
            leg = 0
            if not task:
                continue
            if robot['soft_stop']:
                end(SOFT_STOPPED)
            elif not robot['located']:
                task.lost = task.lost or now
                if now - task.lost > settings['lost_s']:
                    end(NO_LOCATION)
            elif settings['blocked']:
                task.lost, task.stuck = None, task.stuck or now
                if now - task.stuck > settings['stuck_s']:
                    end(STUCK)
            else:
                task.lost = task.stuck = None
                if step(task.x, task.y, task.speed):
                    if task.kind != 0:  # a transition point is only passed
                        robot['yaw'] = task.yaw
                    end(ARRIVED)


def relocate(x, y, yaw):
    """Relocation takes seconds and works only near the true position. Guess: 1.5 m and 45 degrees."""
    with lock:
        near = math.hypot(x - robot['x'], y - robot['y']) < 1.5 and abs(angle(yaw - robot['yaw'])) < math.pi / 4
        robot.update(located=False, relocation=0)
    time.sleep(3)
    with lock:
        robot.update(located=near, relocation=2 if near else 3)


def navigate(items, reply):
    global task
    if not {'Value', 'PosX', 'PosY', 'PosZ', 'AngleYaw', 'PointInfo', 'Gait', 'Speed', 'Manner', 'ObsMode',
            'NavMode'} <= items.keys():
        return 0xE004
    wanted = Task(items, reply)
    x, y = robot['x'], robot['y']
    problem = (BUSY if task else WRONG_MODE if robot['mode'] != 1 else SOFT_STOPPED if robot['soft_stop'] else
               LOW_BATTERY if settings['battery'] < 20 else IN_OBSTACLE if world.inside(wanted.x, wanted.y) else
               # Straight navigation fails when the line between two points is not free
               NO_PLAN if not wanted.auto and not world.clear_line(x, y, wanted.x, wanted.y, 0.05) else None)
    if problem:
        if problem != BUSY:
            robot.update(point=wanted.value, status=IDLE, error=problem)
        reply({'Value': wanted.value, 'Status': robot['status'], 'ErrorCode': problem})
    else:
        task = wanted
        robot.update(point=wanted.value, status=NAVIGATING, error=OK)
    return OK


def handle(kind, command, items, reply):
    """Runs one request. Returns the call status that the robot sends for every request."""
    with lock:
        if kind not in (100, 1007):
            commands.append({'t': time.time(), 'kind': kind, 'command': command, 'items': items})
        if (kind, command) == (100, 100):
            return OK  # status reports are not simulated
        if (kind, command) == (1101, 5):
            if items.get('Mode') not in (0, 1, 2):
                return 0xE004
            robot['mode'] = items['Mode']
        elif (kind, command) == (2, 22):
            if not isinstance(items.get('MotionParam'), int):
                return 0xE004
            robot['soft_stop'] = items['MotionParam'] == 2
        elif (kind, command) == (2101, 1):
            if not {'PosX', 'PosY', 'PosZ', 'Yaw'} <= items.keys():
                return 0xE004
            threading.Thread(target=relocate, args=(items['PosX'], items['PosY'], items['Yaw']), daemon=True).start()
            reply({'ErrorCode': 0})
        elif (kind, command) == (1007, 2):
            reply({'Location': 0 if robot['located'] else 1, 'PosX': robot['x'], 'PosY': robot['y'], 'PosZ': 0.0,
                   'Roll': 0.0, 'Pitch': 0.0, 'Yaw': robot['yaw'], 'Confidence': 0.95 if robot['located'] else 0.1,
                   'Relocation': robot['relocation']})
        elif (kind, command) == (1007, 1):
            reply({'Value': robot['point'], 'Status': robot['status'], 'ErrorCode': robot['error']})
        elif (kind, command) == (1003, 1):
            return navigate(items, reply)
        elif (kind, command) == (1004, 1):
            reply({'ErrorCode': 0})
            if task:
                end(CANCELLED)
        else:
            return 0xE003
    return OK


MESSAGES = {OK: 'Success', 0xE001: 'Unsupported data format', 0xE002: 'Data parsing failed',
            0xE003: 'Unsupported protocol type', 0xE004: 'Missing necessary fields'}


def frame(kind, command, number, items):
    body = json.dumps({'PatrolDevice': {'Type': kind, 'Command': command, 'Time': time.strftime('%Y-%m-%d %H:%M:%S'),
                                        'Items': items}}).encode()
    return SYNC + struct.pack('<HHB7x', len(body), number & 0xFFFF, 1) + body


def request(head, body, send):
    number, form = struct.unpack_from('<HB', head, 6)
    kind = command = 0

    def status(code):
        send(frame(kind, command, number, {'ErrorCode': code, 'ErrorMessage': MESSAGES[code]}))

    if form != 1:
        return status(0xE001)
    try:
        message = json.loads(body)['PatrolDevice']
        kind, command, items = int(message['Type']), int(message['Command']), dict(message['Items'])
    except (ValueError, KeyError, TypeError):
        return status(0xE002)
    # The call status goes out first. An arrival follows when the robot gets there.
    waiting = []
    answered = threading.Event()

    def reply(result):
        late = settings['late_ids'] and kind == 1003
        data = frame(kind, command, number + 1000 if late else number, result)
        if answered.is_set():
            send(data)
        else:
            waiting.append(data)

    with lock:
        code = handle(kind, command, items, reply)
        status(code)
        for data in waiting:
            send(data)
        answered.set()


class Tcp(socketserver.BaseRequestHandler):
    def handle(self):
        if settings['link'] == 'closed':
            return
        writing = threading.Lock()

        def send(data):
            if settings['link'] == 'silent':
                return
            try:
                with writing:
                    self.request.sendall(data)
            except OSError:
                pass  # the computer that asked is gone. The robot goes on.

        clients.add(self.request)
        held = b''
        try:
            while True:
                data = self.request.recv(65536)
                if not data:
                    return
                if settings['link'] == 'silent':
                    continue
                held += data
                while True:
                    start = held.find(SYNC)
                    held = held[start:] if start >= 0 else held[-3:]
                    if start < 0 or len(held) < 16:
                        break
                    size = 16 + struct.unpack_from('<H', held, 4)[0]
                    if len(held) < size:
                        break
                    request(held[:16], held[16:size], send)
                    held = held[size:]
        except OSError:
            pass
        finally:
            clients.discard(self.request)


class Udp(socketserver.BaseRequestHandler):
    def handle(self):
        data, sock = self.request
        if settings['link'] == 'ok' and data.startswith(SYNC) and len(data) >= 16:
            request(data[:16], data[16:], lambda reply: sock.sendto(reply, self.client_address))


class Control(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def answer(self, code, value):
        body = json.dumps(value).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith('/commands/'):  # those after this number
            with lock:
                return self.answer(200, commands[int(self.path[10:]):])
        with lock:
            self.answer(200, dict(robot, moving=bool(task) or robot['drive'], settings=settings,
                              commands=len(commands), walls=world.WALLS))

    def do_POST(self):
        change = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        with lock:
            for key, value in change.items():
                # `robot` is what a person at the robot could do: carry it, stand it up again, drive it
                if key == 'robot' and value.keys() <= robot.keys():
                    robot.update(value)
                elif key in settings:
                    settings[key] = value
                else:
                    return self.answer(400, {'error': 'Unknown setting ' + key})
        if change.get('link') == 'closed':
            for sock in list(clients):
                try:
                    sock.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
        self.do_GET()


class TcpServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = daemon_threads = True


def main():
    servers = [TcpServer(('', 30001), Tcp), socketserver.ThreadingUDPServer(('', 30000), Udp),
               ThreadingHTTPServer(('', 9100), Control), cameras.server(settings)]
    for server in servers:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    walk()


if __name__ == '__main__':
    main()
