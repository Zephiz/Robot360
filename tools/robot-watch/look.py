"""Shows on a computer what the detection program sends to Field, without Field. Needs Python 3 with OpenCV.
python3 look.py http://localhost:8091 front            a window; q ends it
python3 look.py http://localhost:8091 front out.jpg 20  saves the picture of every second for 20 seconds on one sheet
python3 look.py http://localhost:8091 front out.r3a 60  records the stream for 60 seconds, for stand-in.py. It shows people, so keep it private."""
import json
import struct
import sys
import time
import urllib.request

COLOURS = {'now': (60, 60, 240), 'look': (40, 190, 250), None: (170, 220, 120)}


def frames(base, camera, pictures=True):
    with urllib.request.urlopen('%s/live?camera=%s%s' % (base, camera, '' if pictures else '&pictures=0'), timeout=5) as r:
        while True:
            head = r.read(8)
            if len(head) < 8:
                return
            a, b = struct.unpack('<II', head)
            yield json.loads(r.read(a)), r.read(b)


def draw(words, jpg):
    import cv2
    import numpy as np
    im = cv2.imdecode(np.frombuffer(jpg, np.uint8), 1) if jpg else np.zeros((600, 800, 3), np.uint8)
    h, w = im.shape[:2]
    for b in words['boxes']:
        (x0, y0, x1, y1), c = [int(v * s) for v, s in zip(b['box'], (w, h, w, h))], COLOURS[b['level']]
        cv2.rectangle(im, (x0, y0), (x1, y1), c, 2)
        cv2.putText(im, '%s %d%s' % (b['name'], b['id'], ', ' + b['more'] if b['more'] else ''), (x0 + 3, max(14, y0 - 6)), 0, .5, c, 2)
    d = words['decision']
    lines = [(words['why'], COLOURS['look'])] if words['why'] else []
    lines += [('%s (%s)' % (a['title'], a['more']), COLOURS[a['level']]) for a in words['warnings']]
    lines += [('%s, %d%% sure' % (d['text'], round(d['sure'] * 100)), (255, 255, 255))] if d else []
    for i, (t, c) in enumerate(lines + [('%.1f checks a second, %d ms old' % (words['rate'], words['age_ms'] or 0), (200, 200, 200))]):
        cv2.putText(im, t, (10, 24 + 24 * i), 0, .6, (0, 0, 0), 4)
        cv2.putText(im, t, (10, 24 + 24 * i), 0, .6, c, 2)
    return im


if __name__ == '__main__':
    base, camera, out, seconds = sys.argv[1].rstrip('/'), sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None, float(sys.argv[4]) if len(sys.argv) > 4 else 20
    begin, sheet, last = time.monotonic(), [], 0
    record = open(out, 'wb') if out and out.endswith('.r3a') else None
    for words, jpg in frames(base, camera):
        t = time.monotonic() - begin
        if record:
            text = json.dumps(dict(words, at=round(t, 3)), separators=(',', ':')).encode()
            record.write(struct.pack('<II', len(text), len(jpg)) + text + jpg)
        elif jpg and out and t - last >= 1:
            sheet, last = sheet + [draw(words, jpg)], t
        elif not out:
            import cv2
            if jpg or words['why']:  # black when the camera can't see
                cv2.imshow(camera, draw(words, jpg))
            if cv2.waitKey(1) == ord('q'):
                break
        if out and t > seconds:
            break
    if sheet:
        import cv2
        import numpy as np
        rows = [sheet[i:i + 4] for i in range(0, len(sheet), 4)]
        rows[-1] += [np.zeros_like(sheet[0])] * (4 - len(rows[-1]))
        cv2.imwrite(out, np.vstack([np.hstack(r) for r in rows]))
