import 'dart:convert';

import 'package:flutter/services.dart';

import 'models.dart';
import 'source.dart';

/// Answers saved from the real Field program running with made-up data (see tool/record_sample.mjs).
class SampleField implements FieldSource {
  SampleField([AssetBundle? bundle]) : _bundle = bundle ?? rootBundle;

  final AssetBundle _bundle;

  @override
  String get name => 'Sample robot';
  @override
  bool get isSample => true;

  Future<Json> _load(String name) async =>
      jsonDecode(await _bundle.loadString('assets/sample/$name.json')) as Json;

  @override
  Future<RobotState> state() async => RobotState(await _load('status'), await _load('overview'));

  @override
  Future<List<MapItem>> maps() async => MapItem.list(await _load('maps'));

  @override
  Future<MapPaths> mapPaths(MapItem map) async => MapPaths((await _load('paths'))[map.name] as Json);

  @override
  Future<FloorPlan> floorPlan(String map) async {
    final plan = await _load('plan');
    return FloorPlan(
      width: plan['width'] as int,
      height: plan['height'] as int,
      pixels: base64.decode(plan['pixels'] as String),
      resolution: (plan['resolution'] as num).toDouble(),
      originX: (plan['origin'][0] as num).toDouble(),
      originY: (plan['origin'][1] as num).toDouble(),
    );
  }

  @override
  Future<List<RunSummary>?> runs() async => RunSummary.list(await _load('runs'));

  @override
  Future<RunDetail> run(String id) async => RunDetail((await _load('views'))[id] as Json);

  @override
  Future<void> signOut() async {}
  @override
  void close() {}
}
