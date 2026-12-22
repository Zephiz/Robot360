import 'dart:async';
import 'dart:math';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:material_ui/material_ui.dart';

import '../field/models.dart';
import '../theme.dart';

typedef Line = List<(double, double)>;

/// A floor plan with the walked path, the route, marks and the robot on it. Pinch to zoom, drag to move.
class PlanView extends StatefulWidget {
  const PlanView({
    super.key,
    required this.plan,
    this.walked = const [],
    this.route = const [],
    this.marks = const [],
    this.pose,
    this.label = 'Floor plan',
  });

  final FloorPlan plan;
  final List<Line> walked;
  final List<RunPoint> route;
  final List<RunMark> marks;
  final Pose? pose;
  final String label;

  @override
  State<PlanView> createState() => _PlanViewState();
}

class _PlanViewState extends State<PlanView> {
  ui.Image? _image;
  (FloorPlan, Tones)? _drawn;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _draw();
  }

  @override
  void didUpdateWidget(PlanView old) {
    super.didUpdateWidget(old);
    _draw();
  }

  Future<void> _draw() async {
    final wanted = (widget.plan, Tones.of(context));
    if (_drawn == wanted) return;
    _drawn = wanted;
    final image = await planImage(wanted.$1, wanted.$2);
    if (!mounted || _drawn != wanted) return image.dispose();
    setState(() {
      _image?.dispose();
      _image = image;
    });
  }

  @override
  void dispose() {
    _image?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final plan = widget.plan;
    final tones = Tones.of(context);
    final tallest = MediaQuery.sizeOf(context).height * 0.6;
    return Semantics(
      label: widget.label,
      image: true,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(12),
        child: ColoredBox(
          color: tones.unknown,
          child: LayoutBuilder(
            // Leaves room for the text below, also on a wide and low screen such as the G20's.
            builder: (context, box) => SizedBox(
              width: box.maxWidth,
              height: min(box.maxWidth * plan.height / plan.width, tallest),
              child: _image == null
                  ? null
                  : InteractiveViewer(
                      maxScale: 12,
                      child: CustomPaint(
                        size: Size.infinite,
                        painter: _PlanPainter(
                          _image!,
                          widget,
                          tones,
                          Theme.of(context).textTheme.labelSmall!,
                        ),
                      ),
                    ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Dark pixels are walls, light ones are open floor and the rest was never seen.
Future<ui.Image> planImage(FloorPlan plan, Tones tones) {
  int rgba(Color c) =>
      0xFF000000 | (c.b * 255).round() << 16 | (c.g * 255).round() << 8 | (c.r * 255).round();
  final wall = rgba(tones.wall), floor = rgba(tones.floor), unknown = rgba(tones.unknown);
  final colors = Uint32List(plan.pixels.length);
  for (var i = 0; i < colors.length; i++) {
    final v = plan.pixels[i];
    colors[i] = v < 100
        ? wall
        : v > 215
        ? floor
        : unknown;
  }
  final done = Completer<ui.Image>();
  ui.decodeImageFromPixels(
    colors.buffer.asUint8List(),
    plan.width,
    plan.height,
    ui.PixelFormat.rgba8888,
    done.complete,
  );
  return done.future;
}

class _PlanPainter extends CustomPainter {
  _PlanPainter(this.image, this.view, this.tones, this.text);
  final ui.Image image;
  final PlanView view;
  final Tones tones;
  final TextStyle text;

  @override
  void paint(Canvas canvas, Size size) {
    final plan = view.plan;
    final scale = min(size.width / plan.width, size.height / plan.height);
    final offset = Offset((size.width - plan.width * scale) / 2, (size.height - plan.height * scale) / 2);
    Offset at(double x, double y) {
      final (px, py) = plan.toPixel(x, y);
      return offset + Offset(px, py) * scale;
    }

    canvas.drawImageRect(
      image,
      Rect.fromLTWH(0, 0, plan.width.toDouble(), plan.height.toDouble()),
      offset & Size(plan.width * scale, plan.height * scale),
      Paint()..filterQuality = FilterQuality.medium,
    );
    Paint stroke(Color color, double width) => Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = width
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    void line(Iterable<(double, double)> points, Paint paint) {
      final path = Path();
      var first = true;
      for (final (x, y) in points) {
        final p = at(x, y);
        first ? path.moveTo(p.dx, p.dy) : path.lineTo(p.dx, p.dy);
        first = false;
      }
      canvas.drawPath(path, paint);
    }

    line(view.route.map((p) => (p.x, p.y)), stroke(tones.route, 2));
    for (final walk in view.walked) {
      line(walk, stroke(tones.walked, 3));
    }
    for (final (i, p) in view.route.indexed) {
      _dot(canvas, at(p.x, p.y), '${i + 1}', tones.route);
    }
    for (final (i, m) in view.marks.indexed) {
      if (m.pose != null) _dot(canvas, at(m.pose!.x, m.pose!.y), '${i + 1}', tones.mark, square: true);
    }
    final pose = view.pose;
    if (pose != null) _robot(canvas, at(pose.x, pose.y), pose);
  }

  void _dot(Canvas canvas, Offset at, String number, Color color, {bool square = false}) {
    final shape = square
        ? RRect.fromRectAndRadius(Rect.fromCircle(center: at, radius: 9), const Radius.circular(4))
        : RRect.fromRectAndRadius(Rect.fromCircle(center: at, radius: 9), const Radius.circular(9));
    canvas
      ..drawRRect(shape.inflate(1.5), Paint()..color = tones.floor)
      ..drawRRect(shape, Paint()..color = color);
    final label = TextPainter(
      text: TextSpan(
        text: number,
        style: text.copyWith(color: tones.floor, fontSize: 11, fontWeight: FontWeight.w700),
      ),
      textDirection: TextDirection.ltr,
    )..layout();
    label.paint(canvas, at - Offset(label.width / 2, label.height / 2));
  }

  // The arrow points where the robot faces. A hollow arrow means its position is not certain.
  void _robot(Canvas canvas, Offset at, Pose pose) {
    canvas
      ..save()
      ..translate(at.dx, at.dy)
      ..rotate(-pose.yaw);
    final arrow = Path()
      ..moveTo(15, 0)
      ..lineTo(-10, -10)
      ..lineTo(-5, 0)
      ..lineTo(-10, 10)
      ..close();
    canvas.drawPath(
      arrow,
      Paint()
        ..color = tones.floor
        ..style = PaintingStyle.stroke
        ..strokeWidth = 6
        ..strokeJoin = StrokeJoin.round,
    );
    canvas.drawPath(
      arrow,
      Paint()
        ..color = pose.located ? tones.good : tones.warn
        ..style = pose.located ? PaintingStyle.fill : PaintingStyle.stroke
        ..strokeWidth = 2.5
        ..strokeJoin = StrokeJoin.round,
    );
    canvas.restore();
  }

  @override
  bool shouldRepaint(_PlanPainter old) => old.image != image || old.view != view || old.tones != tones;
}
