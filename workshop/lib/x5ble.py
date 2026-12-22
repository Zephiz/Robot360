#!/usr/bin/env python3
"""Insta360 X5 over Bluetooth LE, from the laptop: start / stop recording, "is it recording?", battery, camera Wi-Fi on.

Why: the laptop has one Wi-Fi and it stays on the robot. Over BLE the X5 answers without a Wi-Fi hop, and BLE can
switch the camera hotspot back on (it turns itself off ~2 min after the last BLE session ends), so the existing
Wi-Fi download (lib/x5wifi.mjs) finds it. See docs/desktop.md (Insta360 X5).

Protocol: written from the public description in soul667/insta360-x5-toolkit docs/x5-ble-protocol.md (MIT,
"Copyright (c) 2026 insta360-x5-toolkit contributors"). Nothing here comes from the licensed Insta360 SDK.
  service 0xBE80, write 0xBE81, notify 0xBE82; every packet is [u32 LE total length incl. itself][payload]
  payload 0x04 MESSAGE: 04 00 00 | code u16 LE | 02 | seq u24 LE | 80 00 00 | protobuf body
          0x05 KEEPALIVE (host sends one every ~2 s)   0x06 SYNC "syNceNdinS" (camera echoes it)
  commands 0x04 start capture, 0x05 stop capture (the 200 reply names the file), 0x0F capture status,
           0x21 open camera Wi-Fi (no reply: the hotspot appears), 0x22 close camera Wi-Fi
  replies 0x00C8 = 200 OK, 0x0190 = 400, 0x01F4 = 500, 0x01F5 = 501, matched on the echoed seq
  notification 0x2010 "08 01" while recording, "08 00" idle

Use (Python 3.10+ with `pip install bleak`; close the Insta360 phone app first, the X5 takes one BLE client):
  python x5ble.py scan
  python x5ble.py status | start | stop | wifi-on | wifi-off       [--name "X5 ABC123"]
  python x5ble.py serve      JSON lines on stdin/stdout, for the wizard (keeps the link and its keep-alive):
                             {"id":1,"op":"status"} -> {"id":1,"ok":true,"recording":false,"battery":87,"out":"..."}
                             ops: status, start, stop, wifi-on, wifi-off, hold {"secs":N}, disconnect
The camera name defaults to the X5 Wi-Fi name in R360_X5_CONF (Tools/Robot360/x5.local.json) without ".OSC" (BLE name "X5 <code>").
"""
import asyncio, json, os, re, struct, sys, threading, time

BE80 = "0000be80-0000-1000-8000-00805f9b34fb"
BE81 = "0000be81-0000-1000-8000-00805f9b34fb"
BE82 = "0000be82-0000-1000-8000-00805f9b34fb"
BATTERY = "00002a19-0000-1000-8000-00805f9b34fb"     # standard Battery Level (service 0x180F)
START, STOP, STATUS, WIFI_ON, WIFI_OFF = 0x04, 0x05, 0x0F, 0x21, 0x22
REC_NOTE = 0x2010
RESP = {0x00C8: "200 OK", 0x0190: "400 Bad Request", 0x01F4: "500 Error", 0x01F5: "501 Not Implemented"}
IDLE_S = 300          # serve: drop the link after this long without a command (unless held)


def frame(payload: bytes) -> bytes:
    return struct.pack("<I", 4 + len(payload)) + payload


def message(code: int, seq: int, body: bytes = b"") -> bytes:
    return frame(bytes([0x04, 0, 0]) + struct.pack("<H", code) + b"\x02" + seq.to_bytes(3, "little") + b"\x80\x00\x00" + body)


SYNC = frame(b"\x06\x00\x00" + b"syNceNdinS")
KEEPALIVE = frame(b"\x05\x00\x00")


def varint(b: bytes, i: int):
    v = s = 0
    while i < len(b):
        x = b[i]; i += 1; v |= (x & 0x7F) << s; s += 7
        if not x & 0x80: break
    return v, i


def pb(b: bytes) -> dict:
    """Minimal protobuf reader: {field: [values]}; length-delimited values stay bytes."""
    out, i = {}, 0
    try:
        while i < len(b):
            key, i = varint(b, i); f, wt = key >> 3, key & 7
            if wt == 0: v, i = varint(b, i)
            elif wt == 2: n, i = varint(b, i); v = bytes(b[i:i + n]); i += n
            elif wt == 1: v = bytes(b[i:i + 8]); i += 8
            elif wt == 5: v = bytes(b[i:i + 4]); i += 4
            else: break
            out.setdefault(f, []).append(v)
    except Exception:
        pass
    return out


def capture_state(body: bytes):
    """0x0F reply body: field 1 = { field 1 = state } (0 idle). Returns (state or None, raw hex)."""
    inner = pb(body).get(1, [b""])[0]
    st = pb(inner).get(1, [0])[0] if isinstance(inner, bytes) else None
    return st, body.hex(" ")


def file_name(body: bytes):
    m = re.search(rb"[ -~]*VID_\d{8}_\d{6}[ -~]*", body)
    return m.group(0).decode("ascii").lstrip("./") if m else None


def default_name():
    try:
        # the X5 Wi-Fi file in the workspace (Tools/Robot360/x5.local.json), passed in by x5ble.mjs as R360_X5_CONF
        c = json.load(open(os.environ["R360_X5_CONF"], encoding="utf-8"))
        return c.get("ble_name") or re.sub(r"\.OSC$", "", c.get("ssid", "")) or None
    except Exception:
        return None


class X5:
    def __init__(self, name=None):
        self.name = name or default_name()
        self.client = None
        self.seq = 0
        self.rx = b""
        self.pending = {}
        self.synced = None
        self.rec_note = None          # (recording bool, time) from the last 0x2010 notification
        self.ka = None
        self.lock = asyncio.Lock()
        self.wchunk = 20
        self.wresp = False

    @property
    def connected(self):
        return bool(self.client and self.client.is_connected)

    def _match(self, d, ad):
        n = (ad.local_name if ad else None) or d.name or ""
        return n == self.name if self.name else n.startswith("X5 ")

    async def connect(self, scan_s=12):
        if self.connected: return
        await self.disconnect()          # a link that dropped: clean it up first
        from bleak import BleakClient, BleakScanner
        dev = await BleakScanner.find_device_by_filter(self._match, timeout=scan_s)
        if not dev:
            raise RuntimeError(f"{self.name or 'X5'} not found over Bluetooth: is the X5 on and within ~10 m, "
                               f"and the Insta360 phone app closed (the X5 takes one Bluetooth client)?")
        self.synced = asyncio.get_running_loop().create_future()
        self.rx = b""
        # Windows sometimes hands back an incomplete service list on a quick reconnect (8 Dec: "no BE81" on the second
        # connect within a minute): the second try asks the camera again instead of the Windows cache
        ch = None
        for attempt in range(2):
            kw = {} if attempt == 0 or sys.platform != "win32" else {"winrt": {"use_cached_services": False}}
            c = BleakClient(dev, disconnected_callback=self._gone, timeout=20, **kw)
            await c.connect()
            self.client = c
            ch = c.services.get_characteristic(BE81)
            if ch: break
            await self.disconnect(); await asyncio.sleep(1)
        if not ch: raise RuntimeError("The X5 has no BE81 characteristic (not an X5, or firmware changed).")
        self.wresp = "write-without-response" not in ch.properties
        await c.start_notify(BE82, self._note)
        await self._write(SYNC)
        try: await asyncio.wait_for(asyncio.shield(self.synced), 3)
        except asyncio.TimeoutError: pass          # the handshake echo is optional per the protocol notes
        self.ka = asyncio.create_task(self._keepalive())

    def _gone(self, _c):
        for f in self.pending.values():
            if not f.done(): f.set_exception(RuntimeError("Bluetooth link to the X5 dropped"))
        self.pending.clear()

    async def disconnect(self):
        if self.ka: self.ka.cancel(); self.ka = None
        c, self.client = self.client, None
        if c:
            try: await c.disconnect()
            except Exception: pass

    async def _keepalive(self):
        while self.connected:
            await asyncio.sleep(2)
            try: await self._write(KEEPALIVE)
            except Exception: pass

    async def _write(self, data: bytes):
        for i in range(0, len(data), self.wchunk):
            await self.client.write_gatt_char(BE81, data[i:i + self.wchunk], response=self.wresp)
            if i + self.wchunk < len(data): await asyncio.sleep(0.015)

    def _note(self, _ch, data: bytearray):
        self.rx += bytes(data)
        while len(self.rx) >= 4:
            n = struct.unpack_from("<I", self.rx)[0]
            if n < 4 or n > 65536: self.rx = b""; return
            if len(self.rx) < n: return
            f, self.rx = self.rx[4:n], self.rx[n:]
            if not f: continue
            if f[0] == 0x06 and self.synced and not self.synced.done(): self.synced.set_result(True)
            elif f[0] == 0x04 and len(f) >= 12:
                code, seq, body = struct.unpack_from("<H", f, 3)[0], int.from_bytes(f[6:9], "little"), f[12:]
                fut = self.pending.pop(seq, None) if code in RESP else None
                if fut and not fut.done(): fut.set_result((code, body))
                elif code == REC_NOTE: self.rec_note = (pb(body).get(1, [0])[0] == 1, time.time())

    async def cmd(self, code, body=b"", timeout=8.0, reply=True):
        async with self.lock:
            await self.connect()
            self.seq = self.seq % 250 + 1
            fut = asyncio.get_running_loop().create_future()
            if reply: self.pending[self.seq] = fut
            await self._write(message(code, self.seq, body))
            if not reply: return 0x00C8, b""
            try: return await asyncio.wait_for(fut, timeout)
            except asyncio.TimeoutError:
                self.pending.pop(self.seq, None)
                raise RuntimeError(f"The X5 did not answer command 0x{code:02X} over Bluetooth within {timeout:.0f} s")

    # None where Bluetooth hides it. BlueZ 5.53 on the M20's GOS takes this service for itself and shows no value.
    async def battery(self):
        try: return int((await self.client.read_gatt_char(BATTERY))[0])
        except Exception: return None

    # ---- the operations the wizard uses; each returns a dict with ok and a one-line "out" ----
    async def op(self, op, **kw):
        t0 = time.time()
        if op == "status":
            code, body = await self.cmd(STATUS)
            if code != 0x00C8: return {"ok": False, "error": f"X5 status: {RESP.get(code, hex(code))}"}
            st, raw = capture_state(body)
            bat = await self.battery()
            rec = None if st is None else st != 0
            txt = "X5 recording" if rec else "X5 not recording" if rec is False else f"X5 recording state unknown ({raw})"
            return {"ok": True, "recording": rec, "state": st, "raw": raw, "battery": bat,
                    "out": txt + (f" · battery {bat}%" if bat is not None else "") + f" · Bluetooth ({time.time() - t0:.1f} s)"}
        if op == "start":
            code, body = await self.cmd(START)
            if code != 0x00C8: return {"ok": False, "error": f"X5 did not start: {RESP.get(code, hex(code))} (already recording, or card full?)"}
            bat = await self.battery()
            return {"ok": True, "recording": True, "battery": bat, "out": "X5 recording started over Bluetooth" + (f" · battery {bat}%" if bat is not None else "")}
        if op == "stop":
            code, body = await self.cmd(STOP, timeout=15)
            if code != 0x00C8: return {"ok": False, "error": f"X5 did not stop: {RESP.get(code, hex(code))} (was it recording?)"}
            f = file_name(body)
            return {"ok": True, "recording": False, "file": f, "out": f"X5 stopped over Bluetooth{', file ' + f if f else ''}"}
        if op == "wifi-on":
            await self.cmd(WIFI_ON, reply=False)
            return {"ok": True, "out": "X5 Wi-Fi switched on over Bluetooth (the hotspot appears ~10 s later, while the link is held)"}
        if op == "wifi-off":
            code, _ = await self.cmd(WIFI_OFF)
            return {"ok": code == 0x00C8, "out": f"X5 Wi-Fi off: {RESP.get(code, hex(code))}"}
        if op == "disconnect":
            await self.disconnect(); return {"ok": True, "out": "Bluetooth link closed"}
        return {"ok": False, "error": f"unknown op {op}"}


async def scan():
    from bleak import BleakScanner
    found = await BleakScanner.discover(timeout=10, return_adv=True)
    rows = sorted(((ad.rssi, d.address, ad.local_name or d.name or "") for d, ad in found.values()), reverse=True)
    for rssi, addr, name in rows:
        if name: print(f"{rssi:5d} dBm  {addr}  {name}{'   <- X5' if name.startswith('X5 ') else ''}")
    print(f"{len(rows)} devices, {sum(1 for r in rows if r[2].startswith('X5 '))} X5")


async def once(op, name):
    x = X5(name)
    try:
        r = await x.op(op)
        if op == "status" and x.rec_note: r["note_2010"] = x.rec_note[0]
        # the hotspot only comes up while the link is held (8 Dec: 12 s with the link held, never when dropped at once)
        if op == "wifi-on": await asyncio.sleep(20); r["out"] += "; link held 20 s"
        return r
    except Exception as e:
        return {"ok": False, "error": str(e) or type(e).__name__}
    finally:
        await x.disconnect()


async def serve(name, camera=X5):
    x, loop, q = camera(name), asyncio.get_running_loop(), asyncio.Queue()
    last, hold_until = time.time(), 0.0

    def reader():
        for line in sys.stdin: loop.call_soon_threadsafe(q.put_nowait, line)
        loop.call_soon_threadsafe(q.put_nowait, None)
    threading.Thread(target=reader, daemon=True).start()

    def send(o):
        sys.stdout.write(json.dumps(o) + "\n"); sys.stdout.flush()

    async def handle(req):
        nonlocal last, hold_until
        rid = req.get("id"); op = req.get("op")
        last = time.time()
        try:
            if op == "hold":
                hold_until = time.time() + float(req.get("secs", 0))
                r = {"ok": True, "out": f"holding the Bluetooth link for {float(req.get('secs', 0)):.0f} s"}
                if req.get("connect"):
                    async with x.lock: await x.connect()
            elif op == "ping":
                r = {"ok": True, "connected": x.connected, "name": x.name}
            else:
                r = await x.op(op)
        except Exception as e:
            r = {"ok": False, "error": str(e) or type(e).__name__}
            if not x.connected: await x.disconnect()
        r.update(id=rid, connected=x.connected)
        if x.rec_note: r["rec_note"] = {"recording": x.rec_note[0], "at": x.rec_note[1]}
        send(r)

    send({"ready": True, "name": x.name})
    while True:
        try: line = await asyncio.wait_for(q.get(), 5)
        except asyncio.TimeoutError: line = ""
        if line is None: break
        if line.strip():
            try: req = json.loads(line)
            except Exception: send({"ok": False, "error": "bad json"}); continue
            asyncio.create_task(handle(req))
        if x.connected and time.time() > max(last + IDLE_S, hold_until):
            await x.disconnect()
    await x.disconnect()


def main():
    a = sys.argv[1:]
    name = None
    if "--name" in a:
        i = a.index("--name"); name = a[i + 1]; del a[i:i + 2]
    op = a[0] if a else "status"
    if op == "scan": asyncio.run(scan()); return
    if op == "serve": asyncio.run(serve(name)); return
    r = asyncio.run(once(op, name))
    print(json.dumps(r))
    sys.exit(0 if r.get("ok") else 1)


if __name__ == "__main__":
    main()
