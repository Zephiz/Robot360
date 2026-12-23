import 'dart:convert';
import 'dart:io';

import 'package:robot360_field/field/certificate.dart';

/// The real Field server with made-up data, from tool/test_robot.mjs.
/// Set FIELD_DIR to test against another version of Field.
class TestRobot {
  TestRobot._(this._process, this.port, this.certificate, this.password);

  static Future<TestRobot> start([List<String> options = const []]) async {
    final field = Platform.environment['FIELD_DIR'];
    final process = await Process.start('node', [
      'tool/test_robot.mjs',
      if (field != null) ...['--field', field],
      ...options,
    ]);
    final requests = <String>[];
    final errors = process.stderr
        .transform(utf8.decoder)
        .transform(const LineSplitter())
        .listen(requests.add);
    final first = await process.stdout
        .transform(utf8.decoder)
        .transform(const LineSplitter())
        .first
        .timeout(const Duration(seconds: 40), onTimeout: () => throw StateError('No test robot: $requests'));
    final info = jsonDecode(first) as Map<String, dynamic>;
    final robot = TestRobot._(
      process,
      info['port'] as int,
      RobotCertificate.read(File(info['certificate'] as String).readAsBytesSync()),
      info['password'] as String,
    );
    robot.requests = requests;
    robot._errors = errors.cancel;
    return robot;
  }

  final Process _process;
  final int port;
  final RobotCertificate certificate;
  final String password;

  /// Every request the robot received, as "METHOD /path".
  late final List<String> requests;
  late final Future<void> Function() _errors;

  Future<void> stop() async {
    _process.kill();
    await _process.exitCode;
    await _errors();
  }
}
