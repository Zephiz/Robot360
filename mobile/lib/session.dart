import 'dart:async';

import 'package:flutter/widgets.dart';

import 'field/models.dart';
import 'field/source.dart';

/// Keeps reading the robot's state while the app is open, and remembers how old the last answer is.
class Session extends ChangeNotifier with WidgetsBindingObserver {
  Session(this.source, {this.every = const Duration(seconds: 2)}) {
    WidgetsBinding.instance.addObserver(this);
    refresh();
  }

  final FieldSource source;
  final Duration every;

  RobotState? state;
  DateTime? updated;
  FieldProblem? problem;
  Timer? _next;
  bool _asking = false, _closed = false, _paused = false;

  /// True while the screen shows something the robot has not confirmed recently.
  bool get stale => problem != null && state != null;

  /// Field ended this sign-in. Nothing more can be read until the person signs in again.
  bool get signedOut => problem?.signedOut ?? false;

  Future<void> refresh() async {
    if (_asking || _closed) return;
    _next?.cancel();
    _asking = true;
    try {
      final now = await source.state();
      if (_closed) return;
      state = now;
      updated = DateTime.now();
      problem = null;
    } on FieldProblem catch (e) {
      problem = e;
    } finally {
      _asking = false;
    }
    if (_closed) return;
    notifyListeners();
    if (!signedOut && !_paused && !source.isSample) _next = Timer(every, refresh);
  }

  void lostWifi() {
    problem = const FieldProblem(
      'The phone left the Wi-Fi. Join the robot or office Wi-Fi again.',
      unreachable: true,
    );
    notifyListeners();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _paused = state == AppLifecycleState.paused || state == AppLifecycleState.hidden;
    if (_paused) {
      _next?.cancel();
    } else if (state == AppLifecycleState.resumed && !signedOut) {
      refresh();
    }
  }

  @override
  void dispose() {
    _closed = true;
    _next?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    source.close();
    super.dispose();
  }
}
