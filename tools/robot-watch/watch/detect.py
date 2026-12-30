"""Finds objects in a picture. The same code reads the PC files (.onnx) and the robot's AI chip files (.rknn)."""
import os

import cv2
import numpy as np

SIZE = 640
NAMES = ('person,bicycle,car,motorcycle,airplane,bus,train,truck,boat,traffic light,fire hydrant,stop sign,parking meter,bench,bird,cat,dog,horse,sheep,cow,'
         'elephant,bear,zebra,giraffe,backpack,umbrella,handbag,tie,suitcase,frisbee,skis,snowboard,sports ball,kite,baseball bat,baseball glove,skateboard,'
         'surfboard,tennis racket,bottle,wine glass,cup,fork,knife,spoon,bowl,banana,apple,sandwich,orange,broccoli,carrot,hot dog,pizza,donut,cake,chair,couch,'
         'potted plant,bed,dining table,toilet,tv,laptop,mouse,remote,keyboard,cell phone,microwave,oven,toaster,sink,refrigerator,book,clock,vase,scissors,'
         'teddy bear,hair drier,toothbrush').split(',')


def nms(boxes, scores, limit=0.6):
    x0, y0, x1, y1 = boxes.T
    area, order, keep = (x1 - x0) * (y1 - y0), scores.argsort()[::-1], []
    while order.size:
        i, rest = order[0], order[1:]
        keep.append(i)
        w = np.minimum(x1[i], x1[rest]) - np.maximum(x0[i], x0[rest])
        h = np.minimum(y1[i], y1[rest]) - np.maximum(y0[i], y0[rest])
        both = np.clip(w, 0, None) * np.clip(h, 0, None)
        order = rest[both / (area[i] + area[rest] - both + 1e-9) <= limit]
    return keep


class Runner:
    """One model file on whatever this computer has: .rknn on the robot's AI chip, .onnx on the processor."""
    def __init__(self, path, threads=2, cores='0'):
        self.chip = path.endswith('.rknn')
        if self.chip:
            from rknnlite.api import RKNNLite, rknn_runtime
            if os.path.exists('/app/compatible'):  # Docker hides the usual place of the chip's name, so compose.robot.yml puts it here
                rknn_runtime.DEVICE_COMPATIBLE_NODE = '/app/compatible'
            if os.environ.get('RKNN_LIB'):  # without Docker the chip's library lies in the program's own folder. Changing LIBRKNNRT_PATH has no effect
                rknn_runtime.RKNNRuntime._get_rknn_api_lib_path = lambda self: os.environ['RKNN_LIB']
            self.net = RKNNLite()
            if self.net.load_rknn(path) or self.net.init_runtime(core_mask=getattr(RKNNLite, 'NPU_CORE_' + cores)):
                raise RuntimeError('the AI chip refused ' + path)
        else:
            import onnxruntime as ort
            o = ort.SessionOptions()
            o.intra_op_num_threads = threads
            self.net = ort.InferenceSession(path, o, providers=['CPUExecutionProvider'])
            self.name = self.net.get_inputs()[0].name

    def __call__(self, rgb_or_bgr, scale):
        if self.chip:  # the chip file holds the scaling itself and wants whole numbers
            return self.net.inference(inputs=[rgb_or_bgr[None]])
        return self.net.run(None, {self.name: rgb_or_bgr.transpose(2, 0, 1)[None].astype(np.float32) * scale})


def fit(im):
    """Keeps the shape of the picture and fills the rest with grey."""
    h, w = im.shape[:2]
    r = min(SIZE / h, SIZE / w)
    a, b = int(h * r), int(w * r)
    out = np.full((SIZE, SIZE, 3), 114, np.uint8)
    out[:a, :b] = cv2.resize(im, (b, a), interpolation=cv2.INTER_LINEAR)
    return out, r


class PPYoloe:
    def __init__(self, path, **k):
        self.run = Runner(path, **k)

    def __call__(self, im, least=0.4):
        pad, r = fit(im)
        out = self.run(pad[:, :, ::-1], 1 / 255)
        boxes, kinds, scores = [], [], []
        for i in range(0, 9, 3):
            d, s = out[i][0], out[i + 1][0]
            n = s.shape[1]
            best = s.max(0)
            ys, xs = np.where(best >= least)
            if not len(ys):
                continue
            e = d[:, ys, xs].reshape(4, 17, -1)
            e = np.exp(e - e.max(1, keepdims=True))
            t = (e * np.arange(17)[None, :, None]).sum(1) / e.sum(1)
            step = SIZE / n
            boxes.append(np.stack([xs + .5 - t[0], ys + .5 - t[1], xs + .5 + t[2], ys + .5 + t[3]], 1) * step)
            kinds.append(s[:, ys, xs].argmax(0))
            scores.append(best[ys, xs])
        return finish(boxes, kinds, scores, r, im)


class Yolox:
    def __init__(self, path, **k):
        self.run = Runner(path, **k)

    def __call__(self, im, least=0.4):
        pad, r = fit(im)
        boxes, kinds, scores = [], [], []
        for o in self.run(pad, 1.0):
            o = o[0]
            n = o.shape[1]
            p = o[4] * o[5:].max(0)
            ys, xs = np.where(p >= least)
            if not len(ys):
                continue
            step, v = SIZE / n, o[:, ys, xs]
            cx, cy, w, h = (v[0] + xs) * step, (v[1] + ys) * step, np.exp(v[2]) * step, np.exp(v[3]) * step
            boxes.append(np.stack([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2], 1))
            kinds.append(v[5:].argmax(0))
            scores.append(p[ys, xs])
        return finish(boxes, kinds, scores, r, im)


def finish(boxes, kinds, scores, r, im):
    if not boxes:
        return []
    b, k, s = np.concatenate(boxes) / r, np.concatenate(kinds), np.concatenate(scores)
    h, w = im.shape[:2]
    b[:, 0::2] = b[:, 0::2].clip(0, w)
    b[:, 1::2] = b[:, 1::2].clip(0, h)
    keep = nms(b + k[:, None] * 4096., s)
    return [(b[i], int(k[i]), float(s[i])) for i in keep]


def judge(heads, box, w):
    """Which word fits this person, or None when it isn't clear. heads: (helmet, bare head, x0, y0, x1, y1) in the picture, w is the picture's width.

    Somebody close stands taller than the picture. The model then sees half a head and often calls hair, a cap or a forehead a helmet, for as long as the person stays there."""
    x0, y0, x1, y1 = box
    # the head must be where this person's head should be, not a neighbour's or a helmet in the hand
    mine = [h for h in heads if max(h[:2]) >= .4 and abs((h[2] + h[4]) / 2 - (x0 + x1) / 2) < (x1 - x0) * .35 and (h[3] + h[5]) / 2 < y0 + (y1 - y0) * .28]
    if not mine or len({h[0] > h[1] for h in mine}) > 1:  # two answers: two people in one box, or a head that could be either
        return None
    yes, no, left, top, right, bottom = max(mine, key=lambda h: max(h[:2]))
    if top < max(3, (bottom - top) * .12) or left < 1 or right > w - 1:  # a part of the head is outside the picture
        return None
    return 'helmet' if yes >= .65 and no <= .1 else 'bare head' if no >= .55 and yes <= .1 else None


class Helmet:
    """Looks at the upper half of one person and says helmet, bare head, or can't tell."""
    def __init__(self, path, **k):
        self.run = Runner(path, **k)
        self.size = SIZE if self.run.chip else self.run.net.get_inputs()[0].shape[2]

    def __call__(self, im, box):
        x0, y0, x1, y1 = box
        side = max(x1 - x0, (y1 - y0) * .5) * 1.3
        top, left = max(0, int(y0 - side * .25)), max(0, int((x0 + x1 - side) / 2))
        c = im[top:int(top + side), left:int((x0 + x1 + side) / 2)]
        if min(c.shape[:2]) < 24:
            return None
        logits, places = self.run(cv2.resize(c, (self.size, self.size))[:, :, ::-1], 1 / 255)
        p, (h, w) = 1 / (1 + np.exp(-logits[0])), c.shape[:2]
        return judge([(float(q[0]), float(q[1]), left + (x - a / 2) * w, top + (y - b / 2) * h, left + (x + a / 2) * w, top + (y + b / 2) * h) for q, (x, y, a, b) in zip(p, places[0]) if q.max() >= .4], box, im.shape[1])


def make(kind, path, **k):
    return {'ppyoloe': PPYoloe, 'yolox': Yolox, 'helmet': Helmet}[kind](path, **k)
