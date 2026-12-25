import 'models.dart';

/// Where the app reads from: a robot, or the sample that comes with the app.
/// There is deliberately nothing here that starts, stops, moves or deletes.
abstract interface class FieldSource {
  /// Shown in the title bar.
  String get name;
  bool get isSample;

  Future<RobotState> state();
  Future<List<MapItem>> maps();
  Future<MapPaths> mapPaths(MapItem map);
  Future<FloorPlan> floorPlan(String map);

  /// Null when this version of Field keeps no runs.
  Future<List<RunSummary>?> runs();
  Future<RunDetail> run(String id);

  Future<void> signOut();
  void close();
}

/// A problem worded for the person using the app.
class FieldProblem implements Exception {
  const FieldProblem(this.message, {this.signedOut = false, this.unreachable = false});

  static const leftWifi = FieldProblem(
    'The phone left the Wi-Fi. Join the robot or office Wi-Fi again.',
    unreachable: true,
  );

  final String message;

  /// Field no longer accepts this sign-in, for example because another device signed in.
  final bool signedOut;
  final bool unreachable;

  @override
  String toString() => message;
}
