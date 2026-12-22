"""Stands in for the `bleak` Bluetooth library on GOS. sim_bluetooth.pth puts it in place of the installed one.

It speaks the X5's own packets, so the framing, replies and notes in workshop/lib/x5ble.py are really used. Set
ROBOT_SIM_REAL_BLEAK=1 to import the installed library instead. There is no radio behind it.
"""
import asyncio
import importlib.abc
import importlib.machinery
import os
import struct
import sys
import types

sys.path.append('/opt/robot-sim')
COMMANDS = {0x04: 'start', 0x05: 'stop', 0x0F: 'status', 0x21: 'wifi-on', 0x22: 'wifi-off'}
WRITE, NOTIFY = ('0000be8%d-0000-1000-8000-00805f9b34fb' % n for n in (1, 2))


def camera(op):
    import x5link
    return x5link.call('/bluetooth', {'op': op})


class Device:
    def __init__(self, name):
        self.name, self.address, self.details = name, '02:00:00:00:00:05', {}


class BleakScanner:
    @staticmethod
    async def find_device_by_filter(wanted, timeout=10.0, **_):
        import x5link
        loop = asyncio.get_running_loop()
        end = loop.time() + timeout
        while loop.time() < end:
            now = x5link.call()
            device = Device(now['name'])
            if not now['asleep'] and now['settings']['reach'] and \
                    wanted(device, types.SimpleNamespace(local_name=now['name'], rssi=-50, manufacturer_data={})):
                return device
            await asyncio.sleep(0.5)
        return None


class BleakClient:
    def __init__(self, device, disconnected_callback=None, timeout=10.0, **_):
        self.gone, self.held, self.note, self.watch, self.is_connected = disconnected_callback, b'', None, None, False
        wanted = types.SimpleNamespace(uuid=WRITE, properties=['write', 'write-without-response'])
        self.services = types.SimpleNamespace(get_characteristic=lambda uuid: wanted if uuid == WRITE else None)

    async def connect(self, **_):
        camera('hold')
        self.is_connected = True
        self.watch = asyncio.ensure_future(self.contact())
        return True

    async def contact(self):
        # A camera that goes out of reach drops the link after a few seconds
        while self.is_connected:
            await asyncio.sleep(2)
            try:
                camera('hold')
            except LookupError:
                self.is_connected = False
                if self.gone:
                    self.gone(self)

    async def disconnect(self):
        self.is_connected = False
        if self.watch:
            self.watch.cancel()
        return True

    async def start_notify(self, _uuid, callback, **_):
        self.note = callback

    async def read_gatt_char(self, uuid, **_):
        # BlueZ 5.53 on GOS does not show the battery service to programs
        raise RuntimeError('Characteristic %s was not found!' % uuid)

    async def write_gatt_char(self, _uuid, data, response=False):
        if not self.is_connected:
            raise RuntimeError('Not connected')
        self.held += bytes(data)
        while len(self.held) >= 4:
            size = struct.unpack_from('<I', self.held)[0]
            if len(self.held) < size:
                return
            packet, self.held = self.held[4:size], self.held[size:]
            asyncio.ensure_future(self.packet(packet))

    def send(self, payload):
        data = struct.pack('<I', len(payload) + 4) + payload
        for at in range(0, len(data), 20):
            self.note(None, bytearray(data[at:at + 20]))

    async def packet(self, packet):
        if packet[0] == 0x06:
            return self.send(packet)
        if packet[0] != 0x04:
            return None
        op = COMMANDS.get(struct.unpack_from('<H', packet, 3)[0])
        if op == 'stop':
            await asyncio.sleep(1.7)
        try:
            now = camera(op) if op else {'code': 0x1F5}
        except LookupError:
            return None  # no answer
        body = b''
        if op == 'status':
            body = b'\x0a\x02\x08' + bytes([1 if now['recording'] else 0])
        elif now.get('file'):
            body = b'\x0a' + bytes([len(now['file'])]) + now['file'].encode()
        if op != 'wifi-on':  # the real camera does not answer this one
            self.send(b'\x04\0\0' + struct.pack('<H', now['code']) + b'\x02' + packet[6:9] + b'\x80\0\0' + body)
        return None


class Finder(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    def find_spec(self, name, path=None, target=None):
        return importlib.machinery.ModuleSpec(name, self) if name == 'bleak' else None

    def create_module(self, spec):
        return None

    def exec_module(self, module):
        module.BleakScanner, module.BleakClient = BleakScanner, BleakClient


def install():
    if not os.environ.get('ROBOT_SIM_REAL_BLEAK'):
        sys.meta_path.insert(0, Finder())
