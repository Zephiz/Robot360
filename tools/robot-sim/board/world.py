"""The made-up building that the pretend robot walks through. No real site is in here.

One frame for everything: the robot starts at (0, 0) facing along x, and every pretend map uses that same frame.
"""
import math

RES = 0.1  # metres per grid cell, as in the vendor's guide
ORIGIN = (-5.0, -7.0)
WIDTH, HEIGHT = 220, 140
UNKNOWN, WALL, FREE = 128, 0, 255
SEES_M = 5.0  # a walk maps what is this close to it

# x from, y from, x to, y to
WALLS = (
    (-4.2, -6.2, 16.2, -6.0), (-4.2, 6.0, 16.2, 6.2), (-4.2, -6.2, -4.0, 6.2), (16.0, -6.2, 16.2, 6.2),
    (6.0, -6.0, 6.2, -1.2), (6.0, 1.2, 6.2, 6.0),  # a wall with a doorway
    (11.0, -1.0, 12.0, 1.0), (0.8, 1.6, 2.2, 2.6),  # a pillar and a desk
)
# The walk that the pretend operator drives while a map is being made
LOOP = ((4, 0), (4, 4), (-2, 4), (-2, -4), (4, -4), (4, 0), (9, 0), (9, 4), (14, 4), (14, -4), (9, -4), (9, 0), (0, 0))


def inside(x, y, margin=0.0):
    """True where a wall is, or closer to one than the margin."""
    return any(a - margin <= x <= c + margin and b - margin <= y <= d + margin for a, b, c, d in WALLS)


def clear_line(x0, y0, x1, y1, margin=0.2):
    steps = max(1, int(math.hypot(x1 - x0, y1 - y0) / 0.05))
    return not any(inside(x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps, margin) for i in range(steps + 1))


def grid(path):
    """The occupancy grid, top row first, of what a walk along `path` has seen."""
    spots = []
    for x, y in path:
        if not spots or math.hypot(x - spots[-1][0], y - spots[-1][1]) > 0.5:
            spots.append((x, y))
    rows = bytearray()
    for row in range(HEIGHT):
        y = ORIGIN[1] + (HEIGHT - row - 0.5) * RES
        for col in range(WIDTH):
            x = ORIGIN[0] + (col + 0.5) * RES
            if not (-4.2 <= x <= 16.2 and -6.2 <= y <= 6.2) or \
                    not any(abs(x - a) < SEES_M and abs(y - b) < SEES_M for a, b in spots):
                rows.append(UNKNOWN)
            else:
                rows.append(WALL if inside(x, y) else FREE)
    return bytes(rows)


def cloud(cells):
    """Points on the walls that are in the grid, as x y z."""
    for row in range(HEIGHT):
        for col in range(WIDTH):
            if cells[row * WIDTH + col] == WALL:
                for level in range(12):
                    yield (ORIGIN[0] + (col + 0.5) * RES, ORIGIN[1] + (HEIGHT - row - 0.5) * RES, level * 0.2)
