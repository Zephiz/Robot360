// What Field on the robot answers, reduced to what the app shows.
// Older versions of Field leave fields out, so everything here can be missing.
import 'dart:typed_data';

typedef Json = Map<String, dynamic>;

double? _num(Object? v) => v is num && v.isFinite ? v.toDouble() : null;
int _int(Object? v) => _num(v)?.round() ?? 0;
String _text(Object? v) => v is String ? v : '';
List<Json> _rows(Object? v) => v is List ? v.whereType<Json>().toList() : const [];
DateTime? _time(Object? v) {
  final ms = _int(v);
  return ms > 0 ? DateTime.fromMillisecondsSinceEpoch(ms) : null;
}

class Pose {
  const Pose(this.x, this.y, this.yaw, {this.located = true, this.confidence, this.searching = false});

  static Pose? parse(Object? v) {
    if (v is! Json) return null;
    final x = _num(v['x']), y = _num(v['y']);
    if (x == null || y == null) return null;
    return Pose(
      x,
      y,
      _num(v['yaw']) ?? 0,
      located: v['loc'] == null || v['loc'] == 0,
      confidence: _num(v['conf']),
      searching: v['reloc'] == 0,
    );
  }

  final double x, y, yaw;

  /// Whether the robot knows where it is on the map.
  final bool located;
  final double? confidence;
  final bool searching;
}

/// One recorder of the run that is going on now.
class Recorder {
  const Recorder(this.id, this.ok, this.text);
  final String id, text;
  final bool? ok;

  String get name => recorderName(id);
}

String recorderName(String id) =>
    const {'path': 'Path', 'front': 'Front camera', 'rear': 'Rear camera', 'x5': 'X5'}[id] ?? id;

/// The X5 as Field last saw it. The app never asks Field to contact the camera.
class X5State {
  X5State(Json v)
    : contact = v['contact'] as bool?,
      recording = v['recording'] as bool?,
      waking = v['waking'] == true,
      problem = _text(v['problem']),
      checkedAt = _time(v['checkedAt']),
      battery = _num(v['battery'] ?? (v['details'] is Json ? v['details']['battery'] : null)),
      freeBytes = _num(v['details'] is Json ? v['details']['free'] : null);

  final bool? contact, recording;
  final bool waking;
  final String problem;
  final DateTime? checkedAt;
  final double? battery, freeBytes;
}

class RobotState {
  RobotState(Json status, [Json overview = const {}])
    : phase = _text(status['phase']),
      mappingSeconds = _int(status['seconds']),
      mappingName = _text(status['prefix']),
      problem = _text(status['problem']),
      recording = status['recording'] == true,
      hasLibrary = status['hasLibrary'] == true,
      hasRoutes = status['hasRoutes'] == true,
      watching = status['control'] is Json && status['control']['mine'] == false,
      controlled = status['control'] is Json && status['control']['other'] is Json,
      activeMap = _text(overview['activeMap'] ?? status['activeMap']),
      mapWarning = _text(overview['mapWarning']),
      pose = Pose.parse(overview['pose']),
      runActive = overview['active'] == true,
      saving = overview['saving'] == true,
      unsaved = overview['unsaved'] == true,
      run = overview['run'] is Json && _text(overview['run']['runId']).isNotEmpty
          ? RunNow(overview['run'] as Json)
          : null,
      freeBytes = _num(overview['recorders'] is Json ? overview['recorders']['free'] : null),
      x5 = overview['recorders'] is Json && overview['recorders']['x5'] is Json
          ? X5State(overview['recorders']['x5'] as Json)
          : null;

  final String phase, mappingName, problem, activeMap, mapWarning;
  final int mappingSeconds;
  final bool recording, hasLibrary, hasRoutes, runActive, saving, unsaved;

  /// This Field lets several devices in, and this one only watches. False for older versions, which
  /// signed out the device used before.
  final bool watching;

  /// Another device is in control. Only known while [watching].
  final bool controlled;
  final Pose? pose;
  final RunNow? run;
  final double? freeBytes;
  final X5State? x5;

  bool get mapping => const ['starting', 'building', 'stopping', 'checking'].contains(phase);
  bool get mappingUnclear => const ['uncertain', 'restore'].contains(phase);
}

class RunNow {
  RunNow(Json v)
    : id = _text(v['runId']),
      name = _text(v['routeName']),
      manual = v['kind'] == 'manual',
      status = _text(v['status']),
      current = _int(v['currentIndex']),
      done = _int(v['done']),
      total = _int(v['total']),
      seconds = _int(v['elapsedSec']),
      error = _text(v['lastError']),
      stopUnclear = _text(v['unconfirmed']).isNotEmpty,
      live = [for (final r in _rows(v['live'])) Recorder(_text(r['id']), r['ok'] as bool?, _text(r['text']))];

  final String id, name, status, error;
  final bool manual;

  /// The run ended, but the robot did not confirm that it stopped. Newer versions of Field say so.
  final bool stopUnclear;
  final int current, done, total, seconds;
  final List<Recorder> live;
}

class MapItem {
  MapItem(Json v)
    : id = _text(v['id']),
      name = _text(v['name']),
      active = v['active'] == true,
      restriction = _text(v['restriction']),
      saved = _time(v['stamp']);

  final String id, name, restriction;
  final bool active;
  final DateTime? saved;

  static List<MapItem> list(Json v) => [
    for (final f in _rows(v['files']))
      if (f['map'] == true) MapItem(f),
  ];
}

/// The paths walked while a map was made, and Field's warning about it.
class MapPaths {
  MapPaths(Json v)
    : warning = _text(v['warning']),
      metres = [for (final p in _rows(v['paths'])) _num(p['distance']) ?? 0].fold(0, (a, b) => a + b),
      paths = [
        for (final p in _rows(v['paths']))
          [
            for (final q in (p['points'] as List? ?? const []))
              if (q is List && q.length >= 2 && _num(q[0]) != null && _num(q[1]) != null)
                (_num(q[0])!, _num(q[1])!),
          ],
      ];

  final String warning;
  final double metres;
  final List<List<(double, double)>> paths;
}

/// A floor plan as grey pixels, and how it lies in the robot's coordinates.
class FloorPlan {
  FloorPlan({
    required this.width,
    required this.height,
    required this.pixels,
    required this.resolution,
    required this.originX,
    required this.originY,
    this.step = 1,
    int? sourceHeight,
  }) : sourceHeight = sourceHeight ?? height {
    if (width < 1 || height < 1 || pixels.length != width * height || !(resolution > 0)) {
      throw const FormatException('The floor plan is incomplete.');
    }
  }

  final int width, height, step, sourceHeight;
  final Uint8List pixels;
  final double resolution, originX, originY;

  // The same conversion as routeGrid in field/route-map.js. Map Y points up, picture Y points down.
  (double, double) toPixel(double x, double y) =>
      ((x - originX) / resolution / step, (sourceHeight - (y - originY) / resolution) / step);
}

class RunSummary {
  RunSummary(Json v)
    : id = _text(v['runId']),
      name = _text(v['routeName']),
      manual = v['kind'] == 'manual',
      status = _text(v['status']),
      stopUnclear = _text(v['unconfirmed']).isNotEmpty,
      map = _text(v['map']),
      place = [_text(v['site']), _text(v['floor'])].where((s) => s.isNotEmpty).join(' · '),
      done = _int(v['done']),
      total = _int(v['total']),
      marks = _int(v['marks']),
      files = _int(v['files']),
      unsaved = _int(v['unsaved']),
      parts = _int(v['parts']),
      started = _time(v['startedAt']),
      ended = _time(v['endedAt']);

  final String id, name, status, map, place;
  final bool manual, stopUnclear;
  final int done, total, marks, files, unsaved, parts;
  final DateTime? started, ended;

  static List<RunSummary> list(Json v) => [for (final r in _rows(v['runs'])) RunSummary(r)];
}

class RunFile {
  RunFile(Json v, this.part)
    : kind = _text(v['kind']),
      camera = _text(v['camera']),
      name = _text(v['name']),
      state = _text(v['state']),
      note = _text(v['note']),
      bytes = _int(v['bytes']);

  final int part, bytes;
  final String kind, camera, name, state, note;

  String get title => recorderName(kind == 'camera' ? camera : kind);

  /// The file name the X5 gave. Field writes other words here when it has none.
  String? get clip => kind == 'x5' && name.toLowerCase().endsWith('.insv') ? name : null;

  bool get safe => state == 'saved' || state == 'oncamera';
}

class RunPoint {
  RunPoint(Json v)
    : label = _text(v['label']),
      x = _num(v['x']) ?? 0,
      y = _num(v['y']) ?? 0,
      stop = v['kind'] == 1;
  final String label;
  final double x, y;
  final bool stop;
}

class RunMark {
  RunMark(Json v) : time = _time(v['t']), note = _text(v['note']), pose = Pose.parse(v['pose']);
  final DateTime? time;
  final String note;
  final Pose? pose;
}

class RunDetail {
  RunDetail(Json v)
    : summary = RunSummary(v['run'] is Json ? v['run'] as Json : const {}),
      saving = v['saving'] == true,
      error = v['run'] is Json ? _text(v['run']['lastError']) : '',
      points = [
        if (v['run'] is Json && v['run']['route'] is Json)
          for (final p in _rows(v['run']['route']['points'])) RunPoint(p),
      ],
      marks = [
        if (v['run'] is Json)
          for (final m in _rows(v['run']['marks'])) RunMark(m),
      ],
      files = [
        if (v['run'] is Json)
          for (final (i, part) in _rows(v['run']['parts']).indexed)
            for (final f in _rows(part['files'])) RunFile(f, i + 1),
      ],
      parts = v['run'] is Json ? _rows(v['run']['parts']).length : 0,
      track = _track(v['track']);

  // Rows of [part, time, x, y, heading, 1 when the position was lost].
  // The line breaks between parts and where the position was lost.
  static List<List<(double, double)>> _track(Object? rows) {
    final lines = <List<(double, double)>>[];
    List<dynamic>? last;
    for (final row in rows is List ? rows : const []) {
      if (row is! List || row.length < 6) continue;
      final x = _num(row[2]), y = _num(row[3]);
      if (x == null || y == null) continue;
      if (last == null || last[0] != row[0] || last[5] == 1 || row[5] == 1) lines.add([]);
      lines.last.add((x, y));
      last = row;
    }
    return lines;
  }

  final RunSummary summary;
  final bool saving;
  final String error;
  final int parts;
  final List<RunPoint> points;
  final List<RunMark> marks;
  final List<RunFile> files;
  final List<List<(double, double)>> track;
}
