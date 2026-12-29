"""Stands in for the parts of ROS 2 Foxy's Python library that Field's LiDAR helper uses on NOS.

It hands out /LIDAR/POINTS and /ODOM ten times a second, as the bytes that the real robot sends (read from it on 29
December 2026). The points come from the made-up building, seen from where the pretend robot stands. A minute recorded
on the real robot takes their place when it lies in /opt/robot-sim/lidar.r3l: `sim.mjs lidar FILE` puts it there.
As on the robot, only root receives anything.
"""
import json
import math
import os
import struct
import sys
import time
import types
import urllib.request
from pathlib import Path

import numpy as np

sys.path.append('/opt/robot-sim')
import world  # noqa: E402

RECORDED = Path('/opt/robot-sim/lidar.r3l')
HIGH, EYE = 2.8, 0.45  # metres: the ceiling, and the LiDAR above the floor
LINES, TURN = 96, 500
POINT = np.dtype(dict(names=['x', 'y', 'z', 'intensity', 'ring', 'timestamp'], itemsize=26,
                      formats=['<f4', '<f4', '<f4', '<f4', '<u2', '<f8'], offsets=[0, 4, 8, 12, 16, 18]))


class Bytes:
    """Writes a message the way it travels (CDR, little endian)."""

    def __init__(self):
        self.out = bytearray()

    def num(self, kind, *values):
        size = struct.calcsize('<' + kind)
        self.out += b'\0' * (-len(self.out) % size) + struct.pack('<%d%s' % (len(values), kind), *values)
        return self

    def text(self, value):
        self.num('I', len(value) + 1)
        self.out += value.encode() + b'\0'
        return self

    def head(self, t, frame):
        whole = round(t * 1e9)
        return self.num('i', whole // 10**9).num('I', whole % 10**9).text(frame)

    def done(self):
        return b'\0\1\0\0' + bytes(self.out)


def cloud_message(t, xyz, shade):
    table = np.zeros(len(xyz), POINT)
    table['x'], table['y'], table['z'], table['intensity'] = xyz[:, 0], xyz[:, 1], xyz[:, 2], shade
    table['timestamp'] = t + np.linspace(0, 0.1, len(xyz))
    m = Bytes().head(t, 'lidar_link').num('I', 1, len(xyz), len(POINT.names))
    for name, kind in zip(POINT.names, (7, 7, 7, 7, 4, 8)):
        m.text(name).num('I', POINT.fields[name][1]).num('B', kind).num('I', 1)
    m.num('B', 0).num('I', 26, 26 * len(xyz), 26 * len(xyz))
    m.out += table.tobytes()
    return m.num('B', 1).done()


def pose_message(t, pose):
    return Bytes().head(t, 'map').text('base_link').num('d', *pose).num('d', *[0.0] * 78).done()


def robot():
    with urllib.request.urlopen('http://aos:9100/', timeout=1) as answer:
        return json.load(answer)


def look(x, y, yaw, step):
    """What the LiDAR sees from here, in metres from the robot. A bright patch walks round, to show that it is live."""
    up = (np.arange(LINES) / LINES - 0.5) * 2.6 + (step % 2) * 0.013
    turn = (np.arange(TURN) + (step % 5) / 5) / TURN * 2 * math.pi
    up, turn = [a.ravel() for a in np.meshgrid(up, turn)]
    ray = np.stack([np.cos(up) * np.cos(turn), np.cos(up) * np.sin(turn), np.sin(up)], axis=1)
    c, s = math.cos(yaw), math.sin(yaw)
    out = np.stack([c * ray[:, 0] - s * ray[:, 1], s * ray[:, 0] + c * ray[:, 1], ray[:, 2]], axis=1)
    out[np.abs(out) < 1e-9] = 1e-9
    eye = np.array([x, y, EYE])
    far = np.where(out[:, 2] < 0, -EYE / out[:, 2], (HIGH - EYE) / out[:, 2])
    round_ = time.time() / 4
    person = (x + 2 * math.cos(round_) - 0.2, y + 2 * math.sin(round_) - 0.2, x + 2 * math.cos(round_) + 0.2,
              y + 2 * math.sin(round_) + 0.2)
    for i, (x0, y0, x1, y1) in enumerate(world.WALLS + (person,)):
        top = 1.75 if i == len(world.WALLS) else HIGH
        a, b = (np.array([x0, y0, 0]) - eye) / out, (np.array([x1, y1, top]) - eye) / out
        near, away = np.minimum(a, b).max(axis=1), np.maximum(a, b).min(axis=1)
        hit = (near < away) & (near > 0.05) & (near < far)
        far = np.where(hit, near, far)
    return ray * far[:, None], np.full(len(ray), 30)


class Recorded:
    """The minute from the real robot, over and over."""

    def __init__(self):
        self.pictures, self.poses = [], []
        data, at = RECORDED.read_bytes(), 0
        while at < len(data):
            head, size = struct.unpack_from('<II', data, at)
            about, body = json.loads(data[at + 8:at + 8 + head]), data[at + 8 + head:at + 8 + head + size]
            at += 8 + head + size
            if about['kind'] == 'picture':
                self.pictures.append(np.frombuffer(body, dtype=np.dtype([('p', '<i2', 3), ('i', '<u2')])))
            elif about['kind'] == 'raw' and about['topic'] == '/ODOM':
                self.poses.append(body[12:])

    def at(self, t, step):
        row = self.pictures[step // 2 % len(self.pictures)]
        pose = bytearray(struct.pack('<4siI', b'\0\1\0\0', int(t), round(t % 1 * 1e9))
                         + self.poses[step % len(self.poses)])
        return cloud_message(t - 0.1, row['p'] * 0.005, row['i']), bytes(pose)


class Node:
    def __init__(self, *_, **__):
        self.wanted, self.step, self.due, self.queue, self.last = {}, 0, time.time(), [], None
        self.recorded = Recorded() if RECORDED.exists() else None

    def create_subscription(self, kind, topic, act, qos, raw=False):
        assert raw, 'The pretend ROS only gives raw messages.'
        self.wanted[topic] = act

    def destroy_node(self):
        self.wanted = {}

    def pretend(self, t):
        r = robot()
        t0, x0, y0, yaw0 = self.last or (t - 0.1, r['x'], r['y'], r['yaw'])
        # The pretend robot turns on the spot in no time. A real one needs a moment, and its LiDAR sees that.
        turn = math.atan2(math.sin(r['yaw'] - yaw0), math.cos(r['yaw'] - yaw0))
        x, y, yaw = r['x'], r['y'], yaw0 + max(-0.12, min(0.12, turn))
        self.last = t, x, y, yaw
        # A picture is gathered between two positions and carries the time of the first one
        points = cloud_message(t0, *look((x0 + x) / 2, (y0 + y) / 2, (yaw0 + yaw) / 2, self.step))
        return points, pose_message(t, [x, y, EYE, 0, 0, math.sin(yaw / 2), math.cos(yaw / 2)])

    def turn(self, timeout):
        """Prepares each picture on time and delivers what is due: points 0.12 s after their time, a position 0.04 s."""
        until = time.time() + (timeout or 0)
        while True:
            now = time.time()
            if now >= self.due:
                t, self.due, self.step = self.due, max(self.due + 0.1, now), self.step + 1
                if self.recorded:
                    points, pose = self.recorded.at(t, self.step)
                else:
                    points, pose = self.pretend(t)
                self.queue += [(t + 0.04, '/ODOM', pose), (t + 0.02, '/LIDAR/POINTS', points)]
                self.queue.sort(key=lambda row: row[0])
            if self.queue and self.queue[0][0] <= time.time():
                _, topic, message = self.queue.pop(0)
                if topic in self.wanted and not os.geteuid():
                    self.wanted[topic](message)
                return
            if time.time() >= until:
                return
            time.sleep(0.004)


class SingleThreadedExecutor:
    def add_node(self, node):
        self.node = node

    def spin_once(self, timeout_sec=None):
        self.node.turn(timeout_sec)

    def shutdown(self):
        self.node = None


def init(args=None):
    pass


def shutdown():
    pass


create_node = Node
Reliability = types.SimpleNamespace(RMW_QOS_POLICY_RELIABILITY_BEST_EFFORT=2)
for name, parts in {
    'rclpy.executors': dict(SingleThreadedExecutor=SingleThreadedExecutor),
    'rclpy.qos': dict(QoSProfile=dict, QoSReliabilityPolicy=Reliability),
    'nav_msgs': {}, 'nav_msgs.msg': dict(Odometry=None),
    'sensor_msgs': {}, 'sensor_msgs.msg': dict(PointCloud2=None),
}.items():
    module = types.ModuleType(name)
    module.__path__ = []
    vars(module).update(parts)
    sys.modules[name] = module
