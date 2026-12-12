#!/usr/bin/env python3
"""PCD Map Checker -- open a .pcd point cloud, check it, and see it from above.

Double-click to run (or `python pcd_check.py`), then press "Open PCD file...".

What it checks:
  * the header is a valid PCD header with x, y and z fields
  * the file is complete -- the data size matches what the header declares
  * how many points are NaN / infinite (corrupt)
  * the size of the mapped area and its height range
  * stray outlier points far from the main cloud
  * whether extra fields such as intensity actually hold data

It then draws a top-down picture of every point, coloured by height, with a
scale bar, which can be saved as a PNG.

Supports ascii, binary and binary_compressed PCD files. Standard library
only -- no numpy, Open3D or other installs needed. Python 3.8 or newer.

Command line, without the window:
    python pcd_check.py map.pcd --report            print the checks
    python pcd_check.py map.pcd --save top.png      also save the picture
"""

from __future__ import annotations

import argparse
import array
import base64
import math
import os
import queue
import struct
import sys
import threading
import zlib

APP_NAME = "PCD Map Checker"
RENDER_LONG_SIDE = 1600         # pixels along the map's longer side
PERCENTILE_SAMPLE = 200_000     # points sampled for percentile estimates

STRUCT_CODES = {
    ("F", 4): "f", ("F", 8): "d",
    ("U", 1): "B", ("U", 2): "H", ("U", 4): "I", ("U", 8): "Q",
    ("I", 1): "b", ("I", 2): "h", ("I", 4): "i", ("I", 8): "q",
}
ARRAY_CODES = {"f": "f", "d": "d", "B": "B", "H": "H", "I": "I", "Q": "Q",
               "b": "b", "h": "h", "i": "i", "q": "q"}


class PCDError(Exception):
    """The file is not a readable PCD. The message is shown to the user."""


# ---------------------------------------------------------------------------
# Reading
# ---------------------------------------------------------------------------

class Header:
    def __init__(self, raw: dict, data_offset: int):
        self.raw = raw
        self.data_offset = data_offset
        try:
            self.fields = raw["FIELDS"].split()
            self.sizes = [int(v) for v in raw["SIZE"].split()]
            self.types = raw["TYPE"].upper().split()
            counts = raw.get("COUNT")
            self.counts = ([int(v) for v in counts.split()] if counts
                           else [1] * len(self.fields))
            self.width = int(raw.get("WIDTH", "0"))
            self.height = int(raw.get("HEIGHT", "1"))
            self.points = int(raw.get("POINTS", self.width * self.height))
            self.data = raw["DATA"].lower()
        except KeyError as exc:
            raise PCDError(f"The header is missing the {exc.args[0]} line.")
        except ValueError as exc:
            raise PCDError(f"The header has a malformed number: {exc}")

        n = len(self.fields)
        if not (len(self.sizes) == len(self.types) == len(self.counts) == n):
            raise PCDError(
                "The header's FIELDS, SIZE, TYPE and COUNT lines have "
                "different lengths."
            )
        for axis in ("x", "y", "z"):
            if axis not in self.fields:
                raise PCDError(
                    f"The file has no '{axis}' field, so it holds no 3D "
                    f"positions. Fields found: {' '.join(self.fields)}"
                )
        if self.data not in {"ascii", "binary", "binary_compressed"}:
            raise PCDError(f"Unknown DATA format '{self.data}'.")
        self.codes = []
        for name, size, kind in zip(self.fields, self.sizes, self.types):
            code = STRUCT_CODES.get((kind, size))
            if code is None:
                raise PCDError(
                    f"Field '{name}' has an unsupported type {kind}{size}."
                )
            self.codes.append(code)

    @property
    def record_size(self) -> int:
        return sum(s * c for s, c in zip(self.sizes, self.counts))


def read_header(handle) -> Header:
    raw = {}
    offset = 0
    for _ in range(64):
        line = handle.readline()
        if not line:
            raise PCDError(
                "The file ends before its DATA line, so it is not a complete "
                "PCD file."
            )
        offset += len(line)
        text = line.decode("ascii", errors="replace").strip()
        if not text or text.startswith("#"):
            continue
        key, _, value = text.partition(" ")
        raw[key.upper()] = value.strip()
        if key.upper() == "DATA":
            return Header(raw, offset)
    raise PCDError("No DATA line in the first 64 lines -- is this a PCD file?")


def lzf_decompress(data: bytes, expected: int) -> bytes:
    """LZF, as used by PCD binary_compressed."""
    out = bytearray(expected)
    i = o = 0
    end = len(data)
    while i < end:
        ctrl = data[i]
        i += 1
        if ctrl < 32:                       # literal run
            length = ctrl + 1
            out[o:o + length] = data[i:i + length]
            i += length
            o += length
            continue
        length = ctrl >> 5                  # back reference
        if length == 7:
            length += data[i]
            i += 1
        ref = o - ((ctrl & 0x1F) << 8) - data[i] - 1
        i += 1
        length += 2
        if ref < 0 or o + length > expected:
            raise PCDError("The compressed data is corrupt.")
        if ref + length <= o:
            out[o:o + length] = out[ref:ref + length]
            o += length
        else:                               # overlapping copy
            for _ in range(length):
                out[o] = out[ref]
                o += 1
                ref += 1
    if o != expected:
        raise PCDError(
            f"The compressed data unpacked to {o:,} bytes, expected "
            f"{expected:,}. The file is damaged or truncated."
        )
    return bytes(out)


class FieldStats:
    """Running min/max for a non-position field, without storing it."""

    def __init__(self, name: str):
        self.name = name
        self.low = math.inf
        self.high = -math.inf
        self.nonzero = 0

    def add(self, value: float) -> None:
        if value < self.low:
            self.low = value
        if value > self.high:
            self.high = value
        if value:
            self.nonzero += 1


class Cloud:
    def __init__(self, header: Header, file_size: int):
        self.header = header
        self.file_size = file_size
        self.x = array.array("d")
        self.y = array.array("d")
        self.z = array.array("d")
        self.read = 0              # records actually present in the file
        self.bad = 0               # NaN / inf positions
        self.size_message = ""
        self.size_ok = True
        self.extra = [FieldStats(name) for name in header.fields
                      if name not in {"x", "y", "z", "_"}]


def load_cloud(path: str, progress=lambda text, fraction: None) -> Cloud:
    try:
        file_size = os.path.getsize(path)
        handle = open(path, "rb")
    except FileNotFoundError:
        raise PCDError(f"File not found: {path}")
    except PermissionError:
        raise PCDError(f"No permission to read: {path}")
    except OSError as exc:
        raise PCDError(f"Cannot open {path}: {exc.strerror or exc}")
    with handle:
        header = read_header(handle)
        cloud = Cloud(header, file_size)
        progress("Reading points...", 0.0)
        if header.data == "ascii":
            _load_ascii(handle, cloud, progress)
        elif header.data == "binary":
            _load_binary(handle, cloud, progress)
        else:
            _load_compressed(handle, cloud, progress)
    return cloud


def _keep(cloud: Cloud, x: float, y: float, z: float) -> None:
    if math.isfinite(x) and math.isfinite(y) and math.isfinite(z):
        cloud.x.append(x)
        cloud.y.append(y)
        cloud.z.append(z)
    else:
        cloud.bad += 1


def _field_slots(header: Header) -> dict:
    """Index of each field's first element within a flattened record."""
    slots, position = {}, 0
    for name, count in zip(header.fields, header.counts):
        slots.setdefault(name, position)
        position += count
    return slots


def _load_ascii(handle, cloud: Cloud, progress) -> None:
    header = cloud.header
    slots = _field_slots(header)
    ix, iy, iz = slots["x"], slots["y"], slots["z"]
    extras = [(stat, slots[stat.name]) for stat in cloud.extra]
    width = sum(header.counts)
    malformed = 0
    for number, line in enumerate(handle):
        parts = line.split()
        if not parts:
            continue
        if len(parts) < width:
            malformed += 1
            continue
        try:
            _keep(cloud, float(parts[ix]), float(parts[iy]), float(parts[iz]))
            for stat, slot in extras:
                stat.add(float(parts[slot]))
        except ValueError:
            malformed += 1
            continue
        cloud.read += 1
        if number % 200_000 == 0 and header.points:
            progress("Reading points...", min(1.0, number / header.points))
    cloud.size_ok = cloud.read == header.points and not malformed
    cloud.size_message = (
        f"{cloud.read:,} point lines read, header declares "
        f"{header.points:,}"
        + (f"; {malformed:,} malformed lines" if malformed else "")
    )


def _load_binary(handle, cloud: Cloud, progress) -> None:
    header = cloud.header
    body = handle.read()
    expected = header.points * header.record_size
    cloud.size_ok = len(body) == expected
    cloud.size_message = (
        f"{len(body):,} data bytes, header declares {expected:,} "
        f"({header.points:,} points x {header.record_size} bytes)"
    )
    usable = len(body) - len(body) % header.record_size
    fmt = "<" + "".join(code * count
                        for code, count in zip(header.codes, header.counts))
    slots = _field_slots(header)
    ix, iy, iz = slots["x"], slots["y"], slots["z"]
    extras = [(stat, slots[stat.name]) for stat in cloud.extra]
    total = max(1, usable // header.record_size)
    for number, record in enumerate(struct.iter_unpack(fmt, body[:usable])):
        _keep(cloud, record[ix], record[iy], record[iz])
        for stat, slot in extras:
            stat.add(record[slot])
        if number % 250_000 == 0:
            progress("Reading points...", number / total)
    cloud.read = usable // header.record_size


def _load_compressed(handle, cloud: Cloud, progress) -> None:
    header = cloud.header
    sizes = handle.read(8)
    if len(sizes) < 8:
        raise PCDError("The compressed data block is missing.")
    packed, unpacked = struct.unpack("<II", sizes)
    data = handle.read(packed)
    expected = header.points * header.record_size
    if len(data) < packed:
        raise PCDError(
            f"The file is truncated: {len(data):,} of {packed:,} compressed "
            "bytes are present."
        )
    if unpacked != expected:
        raise PCDError(
            f"The compressed block unpacks to {unpacked:,} bytes but the "
            f"header implies {expected:,}."
        )
    progress("Decompressing...", 0.0)
    raw = lzf_decompress(data, unpacked)
    cloud.size_ok = True
    cloud.size_message = (
        f"compressed {packed:,} bytes -> {unpacked:,} bytes, matching "
        f"{header.points:,} points"
    )

    # binary_compressed stores each field as its own contiguous column.
    columns, start = {}, 0
    for name, size, code, count in zip(header.fields, header.sizes,
                                       header.codes, header.counts):
        length = header.points * size * count
        column = array.array(ARRAY_CODES[code])
        column.frombytes(raw[start:start + length])
        if sys.byteorder != "little":
            column.byteswap()
        columns.setdefault(name, (column, count))
        start += length

    xs, step_x = columns["x"]
    ys, step_y = columns["y"]
    zs, step_z = columns["z"]
    for i in range(header.points):
        _keep(cloud, xs[i * step_x], ys[i * step_y], zs[i * step_z])
        if i % 250_000 == 0:
            progress("Reading points...", i / max(1, header.points))
    for stat in cloud.extra:
        column, count = columns[stat.name]
        for i in range(header.points):
            stat.add(column[i * count])
    cloud.read = header.points


# ---------------------------------------------------------------------------
# Checking
# ---------------------------------------------------------------------------

def percentile(sorted_values, fraction: float) -> float:
    index = min(len(sorted_values) - 1, max(0, int(fraction * len(sorted_values))))
    return sorted_values[index]


def sampled_sorted(values) -> list:
    step = max(1, len(values) // PERCENTILE_SAMPLE)
    return sorted(values[::step])


class Report:
    """Checks and numbers, ready to print or to show in the window."""

    def __init__(self, path: str, cloud: Cloud):
        self.path = path
        self.cloud = cloud
        self.lines: list[tuple[str, str]] = []   # (status, text)
        self.verdict = "OK"
        self.bounds = None                        # robust x/y window
        self.z_band = None                        # height colour range

    def add(self, status: str, text: str) -> None:
        self.lines.append((status, text))
        rank = {"OK": 0, "INFO": 0, "WARN": 1, "FAIL": 2}
        if rank[status] > rank[self.verdict]:
            self.verdict = status

    def text(self) -> str:
        out = [f"{APP_NAME}", f"File: {self.path}", ""]
        for status, text in self.lines:
            out.append(f"[{status:4s}] {text}")
        out.append("")
        out.append({
            "OK": "Verdict: the file is complete and readable.",
            "WARN": "Verdict: readable, with warnings worth a look.",
            "FAIL": "Verdict: problems found -- see FAIL lines above.",
        }[self.verdict])
        return "\n".join(out)


def analyse(path: str, cloud: Cloud) -> Report:
    report = Report(path, cloud)
    header = cloud.header

    report.add("INFO", f"Format: PCD {header.raw.get('VERSION', '?')}, "
                       f"DATA {header.data}, {cloud.file_size / 1e6:.1f} MB")
    report.add("INFO", "Fields: " + ", ".join(
        f"{n} ({t}{s}{'x' + str(c) if c > 1 else ''})"
        for n, t, s, c in zip(header.fields, header.types, header.sizes,
                              header.counts)))
    report.add("OK" if cloud.size_ok else "FAIL",
               ("Complete: " if cloud.size_ok else "Size mismatch: ")
               + cloud.size_message)
    if header.width * header.height and header.width * header.height != header.points:
        report.add("WARN", f"WIDTH x HEIGHT ({header.width} x {header.height}) "
                           f"does not equal POINTS ({header.points:,}).")

    good = len(cloud.x)
    if cloud.bad:
        share = cloud.bad / max(1, cloud.bad + good)
        report.add("WARN" if share < 0.05 else "FAIL",
                   f"{cloud.bad:,} points have NaN/infinite positions "
                   f"({share:.1%}).")
    else:
        report.add("OK", f"{good:,} points, none with NaN/infinite positions.")

    if good < 10:
        report.add("FAIL", "Too few valid points to describe a map.")
        return report

    xs, ys, zs = (sampled_sorted(v) for v in (cloud.x, cloud.y, cloud.z))
    x0, x1 = percentile(xs, 0.005), percentile(xs, 0.995)
    y0, y1 = percentile(ys, 0.005), percentile(ys, 0.995)
    z1p, z99p = percentile(zs, 0.01), percentile(zs, 0.99)
    report.bounds = (x0, x1, y0, y1)
    report.z_band = (percentile(zs, 0.02), percentile(zs, 0.98))

    width, depth = x1 - x0, y1 - y0
    report.add("INFO", f"Mapped area (99% of points): {width:.1f} m x "
                       f"{depth:.1f} m")
    report.add("INFO", f"Full extent: X {min(cloud.x):.2f}..{max(cloud.x):.2f}, "
                       f"Y {min(cloud.y):.2f}..{max(cloud.y):.2f}, "
                       f"Z {min(cloud.z):.2f}..{max(cloud.z):.2f} m")
    span = z99p - z1p
    report.add("OK" if 0.5 <= span <= 15 else "WARN",
               f"Height range (1%..99%): {z1p:.2f} .. {z99p:.2f} m "
               f"({span:.2f} m tall)")
    if width * depth > 0:
        report.add("INFO", f"Density: {good / (width * depth):,.0f} points "
                           "per square metre of footprint")

    # Outliers: well outside the band holding 98% of the points.
    xl, xh = percentile(xs, 0.01), percentile(xs, 0.99)
    yl, yh = percentile(ys, 0.01), percentile(ys, 0.99)
    pad_x, pad_y, pad_z = (xh - xl) * 0.25, (yh - yl) * 0.25, max(0.5, span * 0.25)
    far = sum(
        1 for x, y, z in zip(cloud.x, cloud.y, cloud.z)
        if x < xl - pad_x or x > xh + pad_x
        or y < yl - pad_y or y > yh + pad_y
        or z < z1p - pad_z or z > z99p + pad_z
    )
    if far:
        share = far / good
        report.add("INFO" if share < 0.01 else "WARN",
                   f"{far:,} stray points far from the main cloud "
                   f"({share:.2%}) -- usually reflections; easy to crop.")
    else:
        report.add("OK", "No stray points far from the main cloud.")

    for stat in cloud.extra:
        if stat.low == math.inf:
            continue
        if stat.nonzero == 0:
            report.add("WARN", f"Field '{stat.name}' is zero for every point "
                               "-- it is declared but holds no data.")
        elif stat.low == stat.high:
            report.add("WARN", f"Field '{stat.name}' is constant "
                               f"({stat.low:g}) for every point.")
        else:
            report.add("OK", f"Field '{stat.name}' ranges "
                             f"{stat.low:g} .. {stat.high:g}.")
    return report


# ---------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------

def height_colour(t: float) -> tuple:
    """Blue (low) -> cyan -> yellow -> red (high)."""
    t = 0.0 if t < 0 else 1.0 if t > 1 else t
    stops = ((0.0, (40, 80, 230)), (0.35, (40, 200, 220)),
             (0.7, (240, 220, 50)), (1.0, (230, 50, 40)))
    for (a, ca), (b, cb) in zip(stops, stops[1:]):
        if t <= b:
            u = (t - a) / (b - a)
            return tuple(int(ca[k] + (cb[k] - ca[k]) * u) for k in range(3))
    return stops[-1][1]


def render_top_down(cloud: Cloud, report: Report, long_side=RENDER_LONG_SIDE,
                    progress=lambda text, fraction: None):
    """Return (width, height, rgb_bytes, metres_per_pixel)."""
    x0, x1, y0, y1 = report.bounds
    margin = 0.02 * max(x1 - x0, y1 - y0)
    x0, x1, y0, y1 = x0 - margin, x1 + margin, y0 - margin, y1 + margin
    scale = long_side / max(x1 - x0, y1 - y0)
    width = max(1, int((x1 - x0) * scale) + 1)
    height = max(1, int((y1 - y0) * scale) + 1)

    count = array.array("I", bytes(4 * width * height))
    zsum = array.array("d", bytes(8 * width * height))
    total = len(cloud.x)
    for i, (x, y, z) in enumerate(zip(cloud.x, cloud.y, cloud.z)):
        px = int((x - x0) * scale)
        py = int((y1 - y) * scale)
        if 0 <= px < width and 0 <= py < height:
            k = py * width + px
            count[k] += 1
            zsum[k] += z
        if i % 300_000 == 0:
            progress("Drawing...", i / max(1, total))

    occupied = sorted(c for c in count if c)
    peak = occupied[int(0.98 * (len(occupied) - 1))] if occupied else 1
    z_lo, z_hi = report.z_band
    z_span = max(1e-6, z_hi - z_lo)
    log_peak = math.log1p(peak)

    pixels = bytearray(b"\x18\x18\x18" * (width * height))
    for k, c in enumerate(count):
        if c:
            r, g, b = height_colour((zsum[k] / c - z_lo) / z_span)
            shade = min(1.0, 0.35 + 0.65 * math.log1p(c) / log_peak)
            pixels[3 * k:3 * k + 3] = bytes((int(r * shade), int(g * shade),
                                             int(b * shade)))

    _draw_scale_bar(pixels, width, height, 1.0 / scale)
    return width, height, bytes(pixels), 1.0 / scale


def _draw_scale_bar(pixels: bytearray, width: int, height: int,
                    metres_per_pixel: float) -> None:
    """A white bar of a round length in the bottom-left corner."""
    target = width * 0.2 * metres_per_pixel
    length = next((m for m in (1, 2, 5, 10, 20, 50, 100, 200, 500)
                   if m >= target), 1000)
    bar = int(length / metres_per_pixel)
    thickness = max(3, height // 300)
    left = max(10, width // 40)
    bottom = height - max(10, height // 40)
    for y in range(bottom - thickness, bottom):
        for x in range(left, min(width, left + bar)):
            pixels[3 * (y * width + x):3 * (y * width + x) + 3] = b"\xf0\xf0\xf0"
    for x in (left, min(width - 1, left + bar - 1)):        # end ticks
        for y in range(bottom - thickness * 3, bottom):
            if 0 <= y:
                pixels[3 * (y * width + x):3 * (y * width + x) + 3] = b"\xf0\xf0\xf0"
    _draw_scale_bar.last_length = length


def scale_bar_metres() -> int:
    return getattr(_draw_scale_bar, "last_length", 0)


def encode_png(width: int, height: int, rgb: bytes) -> bytes:
    stride = width * 3
    raw = bytearray()
    for row in range(height):
        raw.append(0)
        raw += rgb[row * stride:(row + 1) * stride]

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (struct.pack(">I", len(data)) + tag + data
                + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))

    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes(raw), 6))
            + chunk(b"IEND", b""))


def check_file(path: str, progress=lambda text, fraction: None):
    """Load, check and render. Returns (report, png_bytes or None)."""
    cloud = load_cloud(path, progress)
    progress("Checking...", 0.0)
    report = analyse(path, cloud)
    png = None
    if report.bounds:
        width, height, rgb, _ = render_top_down(cloud, report, progress=progress)
        progress("Encoding image...", 1.0)
        png = encode_png(width, height, rgb)
        report.add("INFO", f"Picture: top-down view, colour = height "
                           f"{report.z_band[0]:.2f} m (blue) .. "
                           f"{report.z_band[1]:.2f} m (red); white bar = "
                           f"{scale_bar_metres()} m")
    return report, png


# ---------------------------------------------------------------------------
# Window
# ---------------------------------------------------------------------------

def run_window(initial_path: str | None, quit_after: float | None) -> int:
    import tkinter as tk
    from tkinter import filedialog, messagebox, ttk

    root = tk.Tk()
    root.title(APP_NAME)
    root.geometry("1200x800")
    root.minsize(800, 500)

    state = {"png": None, "photo": None, "report": None, "busy": False}
    messages: queue.Queue = queue.Queue()

    toolbar = ttk.Frame(root, padding=6)
    toolbar.pack(fill="x")
    open_button = ttk.Button(toolbar, text="Open PCD file...")
    open_button.pack(side="left")
    save_button = ttk.Button(toolbar, text="Save image...", state="disabled")
    save_button.pack(side="left", padx=6)
    copy_button = ttk.Button(toolbar, text="Copy report", state="disabled")
    copy_button.pack(side="left")
    file_label = ttk.Label(toolbar, text="No file loaded")
    file_label.pack(side="left", padx=12)

    panes = ttk.PanedWindow(root, orient="horizontal")
    panes.pack(fill="both", expand=True, padx=6)
    report_box = tk.Text(panes, width=58, wrap="word", font=("Consolas", 10),
                         relief="flat", padx=8, pady=8)
    for tag, colour in (("OK", "#1a7f37"), ("WARN", "#b35900"),
                        ("FAIL", "#cf222e"), ("INFO", "#57606a")):
        report_box.tag_configure(tag, foreground=colour,
                                 font=("Consolas", 10, "bold"))
    report_box.tag_configure("verdict", font=("Segoe UI", 11, "bold"))
    canvas = tk.Canvas(panes, background="#181818", highlightthickness=0)
    panes.add(report_box, weight=0)
    panes.add(canvas, weight=1)

    status = ttk.Frame(root, padding=(6, 3))
    status.pack(fill="x")
    status_label = ttk.Label(status, text="Press 'Open PCD file...' to begin.")
    status_label.pack(side="left")
    bar = ttk.Progressbar(status, length=220, maximum=1.0)
    bar.pack(side="right")

    report_box.insert("end", "Open a .pcd file to check it.\n\n"
                             "Reads ascii, binary and binary_compressed PCD.\n"
                             "Large maps take a little while -- the bar at "
                             "the bottom shows progress.")
    report_box.configure(state="disabled")

    def show_image(_event=None) -> None:
        canvas.delete("all")
        if not state["png"]:
            return
        full = state.get("full")
        if full is None:
            full = state["full"] = tk.PhotoImage(
                data=base64.b64encode(state["png"]))
        cw, ch = max(1, canvas.winfo_width()), max(1, canvas.winfo_height())
        fit = min(cw / full.width(), ch / full.height())
        # Tk only scales by whole-number zoom and subsample, so pick the
        # zoom/subsample pair that comes closest to filling the panel.
        zoom, sub = max(
            ((z, s) for z in (1, 2) for s in range(1, 13)
             if z / s <= fit),
            key=lambda pair: pair[0] / pair[1], default=(1, 12))
        image = full.zoom(zoom) if zoom > 1 else full
        state["photo"] = image.subsample(sub) if sub > 1 else image
        canvas.create_image(cw // 2, ch // 2, image=state["photo"])

    def show_report(report: Report) -> None:
        report_box.configure(state="normal")
        report_box.delete("1.0", "end")
        for status_text, text in report.lines:
            report_box.insert("end", f"{status_text:4s} ", status_text)
            report_box.insert("end", text + "\n\n")
        verdict = report.text().splitlines()[-1]
        report_box.insert("end", verdict + "\n", "verdict")
        report_box.configure(state="disabled")

    def worker(path: str) -> None:
        try:
            report, png = check_file(
                path, lambda text, fraction: messages.put(("progress", text, fraction)))
            messages.put(("done", report, png))
        except PCDError as exc:
            messages.put(("error", str(exc), None))
        except MemoryError:
            messages.put(("error", "Not enough memory to load this file.", None))
        except Exception as exc:  # noqa: BLE001 -- show anything to the user
            messages.put(("error", f"Unexpected error: {exc!r}", None))

    def start(path: str) -> None:
        if state["busy"]:
            return
        state.update(busy=True, png=None, report=None, full=None)
        canvas.delete("all")
        for button in (open_button, save_button, copy_button):
            button.configure(state="disabled")
        file_label.configure(text=os.path.basename(path))
        status_label.configure(text="Starting...")
        bar.configure(value=0)
        threading.Thread(target=worker, args=(path,), daemon=True).start()

    def poll() -> None:
        try:
            while True:
                kind, first, second = messages.get_nowait()
                if kind == "progress":
                    status_label.configure(text=first)
                    bar.configure(value=second)
                    continue
                state["busy"] = False
                open_button.configure(state="normal")
                if kind == "done":
                    state.update(report=first, png=second)
                    show_report(first)
                    show_image()
                    copy_button.configure(state="normal")
                    if second:
                        save_button.configure(state="normal")
                    status_label.configure(text=first.text().splitlines()[-1])
                    bar.configure(value=1.0)
                else:
                    status_label.configure(text="Could not read the file.")
                    bar.configure(value=0)
                    messagebox.showerror(APP_NAME, first)
        except queue.Empty:
            pass
        root.after(100, poll)

    def choose() -> None:
        path = filedialog.askopenfilename(
            title="Choose a PCD point cloud",
            filetypes=[("PCD point cloud", "*.pcd"), ("All files", "*.*")])
        if path:
            start(path)

    def save() -> None:
        if not state["png"]:
            return
        base = os.path.splitext(file_label.cget("text"))[0] or "map"
        path = filedialog.asksaveasfilename(
            title="Save top-down image", defaultextension=".png",
            initialfile=f"{base}_topdown.png",
            filetypes=[("PNG image", "*.png")])
        if path:
            with open(path, "wb") as out:
                out.write(state["png"])
            status_label.configure(text=f"Saved {path}")

    def copy() -> None:
        if state["report"]:
            root.clipboard_clear()
            root.clipboard_append(state["report"].text())
            status_label.configure(text="Report copied to the clipboard.")

    open_button.configure(command=choose)
    save_button.configure(command=save)
    copy_button.configure(command=copy)
    def on_resize(_event=None) -> None:
        # Redraw once the user stops dragging, not on every pixel.
        if state.get("resize_job"):
            root.after_cancel(state["resize_job"])
        state["resize_job"] = root.after(150, show_image)

    canvas.bind("<Configure>", on_resize)
    root.after(100, poll)
    if initial_path:
        root.after(200, lambda: start(initial_path))
    if quit_after:
        def finish_when_idle() -> None:
            if state["busy"] or (initial_path and not state["report"]):
                root.after(500, finish_when_idle)
            else:
                root.after(int(quit_after * 1000), root.destroy)
        root.after(1000, finish_when_idle)
    root.mainloop()
    return 0


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("pcd", nargs="?", help="PCD file to check")
    parser.add_argument("--report", action="store_true",
                        help="print the checks instead of opening a window")
    parser.add_argument("--save", metavar="PNG",
                        help="save the top-down picture to this file")
    parser.add_argument("--quit-after", type=float, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)

    if args.report or args.save:
        if not args.pcd:
            parser.error("--report and --save need a PCD file")

        def progress(text, fraction):
            print(f"\r{text} {fraction:4.0%}   ", end="", file=sys.stderr)

        try:
            report, png = check_file(args.pcd, progress)
        except PCDError as exc:
            print(f"\nERROR: {exc}", file=sys.stderr)
            return 2
        print("\r" + " " * 40 + "\r", end="", file=sys.stderr)
        print(report.text())
        if args.save and png:
            with open(args.save, "wb") as out:
                out.write(png)
            print(f"\nPicture saved to {args.save}")
        return 1 if report.verdict == "FAIL" else 0

    try:
        return run_window(args.pcd, args.quit_after)
    except ImportError:
        print("This Python has no tkinter, so the window cannot open.\n"
              "Run it from a terminal instead:  python pcd_check.py "
              "map.pcd --report --save map.png", file=sys.stderr)
        return 3


if __name__ == "__main__":
    sys.exit(main())
