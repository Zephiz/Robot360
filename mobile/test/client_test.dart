import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:robot360_field/field/certificate.dart';
import 'package:robot360_field/field/client.dart';
import 'package:robot360_field/field/source.dart';

import 'robot.dart';

Matcher problem(String text, {bool? signedOut}) => throwsA(
  isA<FieldProblem>()
      .having((e) => e.message, 'message', contains(text))
      .having((e) => signedOut == null || e.signedOut == signedOut, 'signed out', true),
);

void main() {
  test('only private addresses are accepted', () {
    for (final good in ['10.21.41.1', '192.168.1.20', '172.16.0.1', '172.31.255.255']) {
      expect(isRobotAddress(good), true, reason: good);
    }
    for (final bad in [
      '',
      '8.8.8.8',
      '172.32.0.1',
      '10.0.0',
      '10.0.0.256',
      '10.0.0.1:8388',
      '010.0.0.1',
      'robot.local',
    ]) {
      expect(isRobotAddress(bad), false, reason: bad);
    }
  });

  test('only a public certificate is accepted', () {
    expect(() => RobotCertificate.read('hello'.codeUnits), throwsFormatException);
    expect(
      () => RobotCertificate.read('-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----'.codeUnits),
      throwsA(isA<FormatException>().having((e) => e.message, 'message', contains('private key'))),
    );
  });

  test('a link pasted from the browser gives the address', () {
    for (final text in [
      '10.21.41.1',
      ' 10.21.41.1:8388 ',
      'https://10.21.41.1:8388/',
      'https://10.21.41.1',
    ]) {
      expect(plainAddress(text), '10.21.41.1', reason: text);
    }
    expect(isRobotAddress(plainAddress('https://example.com:8388/')), false);
    expect(isRobotAddress(plainAddress('10.21.41.1:443')), false);
  });

  group('against the real Field server', () {
    late TestRobot robot;
    setUpAll(() async => robot = await TestRobot.start());
    tearDownAll(() => robot.stop());
    FieldClient client() {
      final c = FieldClient('127.0.0.1', robot.certificate, port: robot.port);
      addTearDown(c.close);
      return c;
    }

    test('reads the robot, its maps and its runs without changing anything', () async {
      final field = client();
      await expectLater(field.state(), problem('signed out', signedOut: true));
      await expectLater(field.signIn('wrong'), problem('pairing code'));
      await field.signIn(robot.password);

      final state = await field.state();
      expect(state.activeMap, 'example-yard-20261222-100000');
      expect(state.pose!.located, true);
      expect(state.runActive, false);

      final maps = await field.maps();
      expect(maps.length, 3);
      expect(maps.where((m) => m.active).single.name, state.activeMap);
      expect(maps.where((m) => m.restriction.isNotEmpty).single.name, 'example-l1-20261221-140000');

      final plan = await field.floorPlan(state.activeMap);
      expect((plan.width, plan.height, plan.resolution), (168, 116, 0.05));
      // The robot stands on open floor, which only holds when the conversion is right.
      final (px, py) = plan.toPixel(state.pose!.x, state.pose!.y);
      expect(plan.pixels[py.floor() * plan.width + px.floor()], 255);

      final jump = await field.mapPaths(maps.firstWhere((m) => m.restriction.isNotEmpty));
      expect(jump.warning, contains('Tracking jump'));

      final runs = await field.runs();
      if (runs != null) {
        expect(runs.map((r) => r.status), ['stopped', 'stopped', 'completed']);
        final walk = await field.run(runs.firstWhere((r) => r.manual).id);
        expect(walk.marks.single.pose, isNotNull);
        expect(walk.files.where((f) => f.kind == 'x5').single.clip, endsWith('.insv'));
        final route = await field.run(runs.last.id);
        expect(route.points.length, 4);
        expect(route.track.expand((l) => l).length, greaterThan(3));
      }
      await field.signOut();
      final writes = robot.requests.where((r) => !r.startsWith('GET ')).toSet();
      expect(writes, {'POST /pair', 'POST /unpair'});
      expect(robot.requests.where((r) => RegExp('recorders|resume|clip|video').hasMatch(r)), isEmpty);
    });

    test('signing in never takes control from a device when Field allows watching', () async {
      final http = HttpClient(context: robot.certificate.context());
      addTearDown(() => http.close(force: true));
      final origin = 'https://127.0.0.1:${robot.port}';
      Future<(int, Map<String, dynamic>, String?)> send(
        String method,
        String path, [
        Object? body,
        String? cookie,
      ]) async {
        final request = await http.openUrl(method, Uri.parse('$origin$path'));
        request.headers
          ..set('origin', origin)
          ..set('x-field', 'mapping')
          ..set('content-type', 'application/json');
        if (cookie != null) request.headers.set('cookie', cookie);
        if (body != null) request.write(jsonEncode(body));
        final reply = await request.close();
        final text = await utf8.decodeStream(reply);
        return (
          reply.statusCode,
          jsonDecode(text) as Map<String, dynamic>,
          reply.headers.value('set-cookie')?.split(';').first,
        );
      }

      // The controller, which signs in without asking only to watch.
      final (paired, answer, cookie) = await send('POST', '/pair', {'code': robot.password});
      expect(paired, 200, reason: '$answer');
      final app = client();
      await app.signIn(robot.password);
      final state = await app.state();
      final (status, now, _) = await send('GET', '/status', null, cookie);
      if (state.watching) {
        expect(state.controlled, true);
        expect(status, 200);
        expect(now['control']['mine'], true);
        await send('POST', '/unpair', const {}, cookie);
        final after = await app.state();
        expect((after.watching, after.controlled), (true, false));
        expect(await app.maps(), isNotEmpty);
        final late = client();
        await late.signIn(robot.password);
        expect((await late.state()).watching, true, reason: 'control was free, and the app must not take it');
      } else {
        expect(now, isNot(contains('control')));
        expect(status, 401);
      }
      expect(state.watching, Platform.environment['FIELD_WATCHES'] == '1');
      await app.signOut();
    });

    test('a second device ends the first sign-in on Field for one device', () async {
      final first = client(), second = client();
      await first.signIn(robot.password);
      await second.signIn(robot.password);
      if ((await second.state()).watching) {
        expect((await first.state()).watching, true);
        return;
      }
      // Field says who took over from pull request 49 onwards.
      final expected = Platform.environment['FIELD_SAYS_TAKEN_OVER'] == '1' ? 'took over' : 'signs in';
      await expectLater(first.state(), problem(expected, signedOut: true));
      expect((await second.state()).activeMap, isNotEmpty);
    });

    test('nothing is sent to a robot with another certificate', () async {
      final other = await TestRobot.start();
      addTearDown(other.stop);
      final field = FieldClient('127.0.0.1', robot.certificate, port: other.port);
      addTearDown(field.close);
      await expectLater(field.signIn('secret'), problem('Nothing was sent'));
      expect(other.requests, isEmpty);
    });

    test('the binary .cer form of the certificate works the same', () async {
      final text = robot.certificate.pem.split('\n').where((l) => !l.startsWith('-')).join();
      final binary = RobotCertificate.read(base64.decode(text));
      expect(binary.fingerprint, robot.certificate.fingerprint);
      final field = FieldClient('127.0.0.1', binary, port: robot.port);
      addTearDown(field.close);
      await field.signIn(robot.password);
      expect((await field.state()).activeMap, isNotEmpty);
    });

    test('an address outside the certificate is refused', () async {
      final before = robot.requests.length;
      expect((robot.certificate.covers('127.0.0.1'), robot.certificate.covers('127.0.0.2')), (true, false));
      final field = FieldClient('127.0.0.2', robot.certificate, port: robot.port);
      addTearDown(field.close);
      await expectLater(field.signIn('secret'), problem('not for 127.0.0.2'));
      expect(robot.requests.length, before);

      // The chosen certificate allows this address, but the robot's own certificate does not name it.
      final other = await TestRobot.start(['--host', '127.0.0.9', '--listen', '127.0.0.1']);
      addTearDown(other.stop);
      expect(other.certificate.covers('127.0.0.1'), true);
      final unnamed = FieldClient('127.0.0.1', other.certificate, port: other.port);
      addTearDown(unnamed.close);
      await expectLater(unnamed.signIn('secret'), problem('Nothing was sent'));
      expect(other.requests, isEmpty);
    });

    test('a limit that the app cannot read is never left out', () async {
      final der = base64.decode(robot.certificate.pem.split('\n').where((l) => !l.startsWith('-')).join());
      expect(AddressLimits.find(der), isNotNull);
      // Turns "only these addresses" into "all but these addresses".
      final at = Iterable<int>.generate(der.length - 3)
          .firstWhere((i) => der[i] == 0x55 && der[i + 1] == 0x1D && der[i + 2] == 0x1E);
      der[der.indexOf(0xA0, at)] = 0xA1;
      expect(AddressLimits.find(der), isNull);
      final before = robot.requests.length;
      final field = FieldClient('127.0.0.1', RobotCertificate.read(der), port: robot.port);
      addTearDown(field.close);
      await expectLater(field.signIn('secret'), problem('Nothing was sent'));
      expect(robot.requests.length, before);
    });

    test('a connection tied to the Wi-Fi works there, and is refused without it', () async {
      final here = await NetworkInterface.list(includeLoopback: true);
      final loopback = here.firstWhere((n) => n.addresses.any((a) => a.address == '127.0.0.1')).name;
      final field = FieldClient('127.0.0.1', robot.certificate, port: robot.port, wifi: loopback);
      addTearDown(field.close);
      await field.signIn(robot.password);
      expect((await field.state()).activeMap, isNotEmpty);

      final before = robot.requests.length;
      final off = FieldClient('127.0.0.1', robot.certificate, port: robot.port, wifi: 'no-such-wifi');
      addTearDown(off.close);
      await expectLater(off.signIn('secret'), problem('left the Wi-Fi'));

      final other = await TestRobot.start();
      addTearDown(other.stop);
      final wrong = FieldClient('127.0.0.1', robot.certificate, port: other.port, wifi: loopback);
      addTearDown(wrong.close);
      await expectLater(wrong.signIn('secret'), problem('Nothing was sent'));
      expect(robot.requests.length, before);
      expect(other.requests, isEmpty);
    });

    test('a robot out of reach is reported as that', () async {
      final free = await ServerSocket.bind('127.0.0.1', 0);
      final port = free.port;
      await free.close();
      final field = FieldClient('127.0.0.1', robot.certificate, port: port);
      addTearDown(field.close);
      await expectLater(field.state(), problem('Cannot reach the robot'));
    });
  });
}
