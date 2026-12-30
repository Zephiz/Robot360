"""Thins the point cloud of a saved map for the live view: python3 map-points.py <full_cloud.pcd>

Reads one file as the Field account and writes nothing to disk. Out come two lengths, a line of JSON and the packed
points, in the same form as robot360-lidar.
"""
import json
import struct
import sys
import zlib

import numpy as np

MOST = 300000  # points that a phone still turns smoothly
KINDS = {('F', 4): '<f4', ('F', 8): '<f8', ('U', 1): 'u1', ('U', 2): '<u2', ('U', 4): '<u4', ('I', 1): 'i1',
         ('I', 2): '<i2', ('I', 4): '<i4'}


def cells(xyz, size):
    k = np.floor(xyz / size).astype(np.int64) + (1 << 20)
    return (k[:, 0] << 42) | (k[:, 1] << 21) | k[:, 2]


def main(path):
    with open(path, 'rb') as f:
        head = {}
        while True:
            line = f.readline(1000)
            if not line or len(head) > 40:
                raise ValueError('no header')
            word, _, rest = line.decode('ascii', 'replace').strip().partition(' ')
            head[word] = rest.split()
            if word == 'DATA':
                break
        if head['DATA'] != ['binary']:
            raise ValueError('not a binary cloud')
        counts = [int(n) for n in head.get('COUNT') or [1] * len(head['FIELDS'])]
        row = np.dtype([(name, KINDS[kind, int(size)], (n,)) if n > 1 else (name, KINDS[kind, int(size)])
                        for name, size, kind, n in zip(head['FIELDS'], head['SIZE'], head['TYPE'], counts)])
        left = int(head['POINTS'][0])
        kept, keys = np.empty((0, 3), np.float32), np.empty(0, np.int64)
        while left > 0:
            part = np.frombuffer(f.read(min(left, 1 << 20) * row.itemsize), dtype=row)
            if not len(part):
                break
            left -= len(part)
            xyz = np.stack([part['x'], part['y'], part['z']], axis=1).astype(np.float32)
            xyz = xyz[np.isfinite(xyz).all(axis=1) & (np.abs(xyz) < 5000).all(axis=1)]
            kept = np.concatenate([kept, xyz])
            keys, first = np.unique(np.concatenate([keys, cells(xyz, 0.1)]), return_index=True)
            kept = kept[first]
    grid = 0.1
    while len(kept) > MOST:
        grid += 0.05
        kept = kept[np.unique(cells(kept, grid), return_index=True)[1]]
    if not len(kept):
        raise ValueError('no points')
    middle = np.rint((kept.min(axis=0) + kept.max(axis=0)) / 2)
    unit = 0.01
    while np.abs(kept - middle).max() / unit > 32000:
        unit *= 2
    whole = np.rint((kept - middle) / unit).astype('<i2')
    steps = np.diff(whole, axis=0, prepend=np.zeros((1, 3), '<i2')).astype('<i2')
    data = zlib.compress(steps.T.tobytes(), 1)
    about = json.dumps(dict(points=len(kept), unit=unit, grid=round(grid, 2),
                            middle=[float(v) for v in middle])).encode()
    sys.stdout.buffer.write(struct.pack('<II', len(about), len(data)) + about + data)


if __name__ == '__main__':
    main(sys.argv[1])
