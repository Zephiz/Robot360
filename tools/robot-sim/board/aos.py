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
IDLE, LEAVES_DOCK, NAVIGATING, COMPLETE, ENTERS_DOCK, PAUSED = 0, 1, 3, 4, 5, 255
CHARGE_POINT = 3
# Motion states of the guide. Ready is what it calls RL Control: standing or walking.
LYING, STANDS_UP, RED, DAMPED, SITTING, READY = 0, 1, 2, 3, 4, 17
RED_S = 3  # the guide: from Soft E-stop to Idle by itself after 3 seconds
UP_S = 2  # Guess: how long standing up takes
HEARD_S = 3  # Guess: how long the reports go on after the last heartbeat
DOCK_S, LIES_S = 3, 3  # Guess: how long the robot needs into the dock, and lies there before it leaves

lock = threading.RLock()
robot = dict(x=0.0, y=0.0, yaw=0.0, mode=0, soft_stop=False, located=True, relocation=1, drive=False,
             point=0, status=IDLE, error=OK, motion=READY, hes=0, sleep=0, charge=0)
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
    reports=True,  # the robot tells its state twice a second to whoever sends a heartbeat
    stands_up=False,  # a lying robot stands up by itself for a point, instead of refusing it
    hang=False,  # connections that are open now take no more commands, but their reports go on
    # What nobody has measured on the real robot yet. The checks try both ways.
    hold=False,  # the reports are held back, and arrive together when this ends
    mode_s=0,  # how long until a switch to navigation mode shows. Below 0: never
    keeps_task=False,  # a task outlives a stop, and goes on when the robot stands again
    lost_cancels=0,  # so many cancels do not arrive
    settles_s=0,  # the task still says walking for this long after an arrival
    rolls_m=0,  # the robot rolls on this far after an arrival
    docks='',  # what a charge point does: nothing, "before" (reached, then into the dock) or "after" (the reverse)
)
task = None
switch = None  # when the navigation mode begins to show
docking = 0  # when the robot began to enter its dock
settled = 0  # when the task stops saying that it walks
rolling = heading = 0.0  # metres left, and where to
clients = set()
hung = set()
listeners = {}  # who sent a heartbeat: how to answer, and when
changed = 0.0  # when the motion state changed
# What the robot was told to do and what somebody did to it, in order. Questions are left out.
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
        self.rising = robot['motion'] != READY


def end(code):
    global task, settled, rolling
    done, task = task, None
    if code == ARRIVED:
        settled, rolling = time.monotonic() + settings['settles_s'], settings['rolls_m']
    robot.update(status=COMPLETE if code == ARRIVED else IDLE, error=code)
    if done:
        done.reply({'Value': done.value, 'Status': robot['status'], 'ErrorCode': code})


def pose(motion):
    global changed
    changed = time.monotonic()
    robot.update(motion=motion, soft_stop=motion == RED or robot['soft_stop'] and motion not in (STANDS_UP, READY))


def person(does):
    """What somebody beside the robot can do with its buttons and its controller."""
    commands.append({'t': time.time(), 'person': does})
    if does == 'red button':
        pose(RED)
    elif does == 'emergency stop':
        robot['hes'] = 1
        pose(LYING)
    elif does == 'release emergency stop':
        robot['hes'] = 0
    elif does == 'stand up' and not robot['hes'] and robot['motion'] in (LYING, SITTING):  # as in the guide
        robot['sleep'] = 0
        pose(STANDS_UP)
    elif does == 'sit':
        pose(SITTING)
    elif does == 'sleep':
        robot['sleep'] = 1
        pose(LYING)
    elif does in ('manual', 'navigation', 'assist'):
        robot['mode'] = ('manual', 'navigation', 'assist').index(does)
    elif does == 'cancel' and task:  # Guess: without a task, a cancel leaves no trace
        end(CANCELLED)


def step(tx, ty, speed):
    """One tick towards a spot. True when it is reached."""
    dx, dy = tx - robot['x'], ty - robot['y']
    left, reach = math.hypot(dx, dy), speed * settings['speed'] * TICK
    if left <= reach:
        robot.update(x=tx, y=ty)
        return True
    robot.update(x=robot['x'] + dx / left * reach, y=robot['y'] + dy / left * reach, yaw=math.atan2(dy, dx))
    return False


def dock(now):
    """One tick in the charging dock. True while the robot does nothing else."""
    global docking, changed
    if docking:
        if now - docking > 1 and robot['motion'] == READY:
            pose(LYING)
        if now - docking > DOCK_S:
            docking = 0
            robot.update(charge=2, status=COMPLETE)
            if task and task.kind == CHARGE_POINT:
                end(ARRIVED)
        return True
    if task and robot['charge'] == 2:
        robot.update(charge=3, status=LEAVES_DOCK)
        changed = now
    if robot['charge'] == 3:
        if robot['motion'] == LYING and now - changed > LIES_S:
            pose(STANDS_UP)
        if robot['motion'] != READY:
            return True
        robot.update(charge=0, status=NAVIGATING if task else IDLE)
    return False


def walk():
    global switch, docking, rolling, heading
    leg = 0
    while True:
        time.sleep(TICK)
        with lock:
            now = time.monotonic()
            if switch and now > switch:
                robot['mode'], switch = 1, None
            if rolling > 0 and not task:
                robot['x'] += math.cos(heading) * 0.6 * TICK
                robot['y'] += math.sin(heading) * 0.6 * TICK
                rolling -= 0.6 * TICK
            if robot['motion'] == RED and now - changed > RED_S:
                pose(LYING)
            elif robot['motion'] == STANDS_UP and now - changed > UP_S:
                pose(READY)
            if robot['drive']:
                if step(*world.LOOP[leg % len(world.LOOP)], SPEED[0]):
                    leg += 1
                continue
            leg = 0
            if dock(now) or not task:
                continue
            if robot['motion'] in (LYING, SITTING) and task.rising and not robot['hes']:
                pose(STANDS_UP)
            if robot['motion'] in (LYING, RED, DAMPED, SITTING):
                if settings['keeps_task']:
                    robot['status'] = PAUSED
                else:
                    end(SOFT_STOPPED)
            elif robot['motion'] == STANDS_UP:
                continue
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
                task.rising = False
                robot['status'] = NAVIGATING
                heading = math.atan2(task.y - robot['y'], task.x - robot['x'])
                if step(task.x, task.y, task.speed):
                    if task.kind == CHARGE_POINT and settings['docks']:
                        docking = now
                        if settings['docks'] == 'before':
                            end(ARRIVED)
                        robot.update(charge=1, status=ENTERS_DOCK)
                        continue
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
    down = robot['motion'] in (RED, DAMPED) or robot['hes'] or robot['sleep'] or (
        robot['motion'] in (LYING, SITTING) and not settings['stands_up'] and not robot['charge'])
    problem = (BUSY if task else WRONG_MODE if robot['mode'] != 1 else SOFT_STOPPED if down else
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
    global switch
    with lock:
        if kind not in (100, 1007):
            commands.append({'t': time.time(), 'kind': kind, 'command': command, 'items': items})
        if (kind, command) == (100, 100):
            return OK
        if (kind, command) == (1101, 5):
            if items.get('Mode') not in (0, 1, 2):
                return 0xE004
            if items['Mode'] == 1 and settings['mode_s'] and robot['mode'] != 1:
                switch = time.monotonic() + settings['mode_s'] if settings['mode_s'] > 0 else None
            else:
                robot['mode'] = items['Mode']
        elif (kind, command) == (2, 22):
            if items.get('MotionParam') not in (LYING, STANDS_UP, RED, DAMPED, SITTING, READY):
                return 0xE004
            pose(items['MotionParam'])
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
            walks = robot['status'] == COMPLETE and time.monotonic() < settled
            reply({'Value': robot['point'], 'Status': NAVIGATING if walks else robot['status'],
                   'ErrorCode': OK if walks else robot['error']})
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


def report():
    """The reports of the guide, 1.3: basic status and faults twice a second, motion ten times a second."""
    beat = 0
    held = []
    while True:
        time.sleep(0.1)
        beat += 1
        with lock:
            now = time.monotonic()
            for who in [w for w, (_, heard) in listeners.items() if now - heard > HEARD_S]:
                del listeners[who]
            sends = [send for send, _ in listeners.values()] if settings['reports'] else []
            basic = {'MotionState': robot['motion'], 'Gait': 0x3002, 'Charge': robot['charge'], 'HES': robot['hes'],
                     'ControlUsageMode': robot['mode'], 'Direction': 0, 'OOA': 0, 'PowerManagement': 0,
                     'Sleep': robot['sleep'], 'Version': 'PRO'}
            motion = {'Roll': 0.0, 'Pitch': 0.0, 'Yaw': robot['yaw']}
            keep = settings['hold']
        now = [(4, {'MotionStatus': motion})]
        if beat % 5 == 0:
            now += [(6, {'BasicStatus': basic}), (3, {'ErrorList': []})]
        held += [(send, frame(1002, command, beat, items)) for send in sends for command, items in now]
        if not keep:
            for send, data in held:
                send(data)
            held = []


def request(head, body, send, who):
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
    if (kind, command) == (100, 100):
        with lock:
            listeners[who] = send, time.monotonic()
    elif who in hung:
        return
    if (kind, command) == (1004, 1) and settings['lost_cancels'] > 0:
        settings['lost_cancels'] -= 1
        with lock:
            commands.append({'t': time.time(), 'kind': kind, 'command': command, 'items': items, 'lost': True})
        return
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
                    request(held[:16], held[16:size], send, self.request)
                    held = held[size:]
        except OSError:
            pass
        finally:
            clients.discard(self.request)
            hung.discard(self.request)
            with lock:
                listeners.pop(self.request, None)


class Udp(socketserver.BaseRequestHandler):
    def handle(self):
        data, sock = self.request
        if settings['link'] == 'ok' and data.startswith(SYNC) and len(data) >= 16:
            request(data[:16], data[16:], lambda reply: sock.sendto(reply, self.client_address), self.client_address)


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
                    if 'soft_stop' in value:
                        pose(RED if value['soft_stop'] else READY)
                elif key == 'person':
                    person(value)
                elif key in settings:
                    settings[key] = value
                else:
                    return self.answer(400, {'error': 'Unknown setting ' + key})
        if 'hang' in change:
            hung.clear()
            hung.update(clients if change['hang'] else ())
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
    threading.Thread(target=report, daemon=True).start()
    walk()


if __name__ == '__main__':
    main()
