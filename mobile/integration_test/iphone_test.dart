import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:robot360_field/field/certificate.dart';
import 'package:robot360_field/field/client.dart';
import 'package:robot360_field/field/source.dart';
import 'package:robot360_field/main.dart' as app;

// The app on a simulated iPhone, with the pretend robot running on the Mac. Start it with tool/check_iphone.mjs.
const _address = String.fromEnvironment('ADDRESS');
const _certificate = String.fromEnvironment('CERTIFICATE');
const _password = String.fromEnvironment('PASSWORD');
const _otherPort = int.fromEnvironment('OTHER_PORT');

Future<void> _see(WidgetTester tester, Finder what, {int seconds = 20}) async {
  for (var i = 0; i < seconds * 10 && what.evaluate().isEmpty; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
  expect(what, findsWidgets);
}

/// Lets the program that started this test take a picture of the whole screen.
Future<void> _shot(WidgetTester tester, String name) async {
  for (var i = 0; i < 30; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
  // ignore: avoid_print
  print('SHOT $name');
  for (var i = 0; i < 30; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  final robot = RobotCertificate.read(base64.decode(_certificate));

  testWidgets('nothing reaches another robot, or leaves without Wi-Fi', (tester) async {
    final other = FieldClient(_address, robot, port: _otherPort, wifi: 'en0');
    final off = FieldClient(_address, robot, wifi: 'no-such-wifi');
    for (final (client, says) in [(other, 'Nothing was sent'), (off, 'left the Wi-Fi')]) {
      await expectLater(
        client.signIn('secret'),
        throwsA(isA<FieldProblem>().having((e) => e.message, 'message', contains(says))),
      );
      client.close();
    }
  }, timeout: const Timeout(Duration(minutes: 2)));

  testWidgets('signs in, reads the robot and signs out', (tester) async {
    await app.main();
    await _see(tester, find.text('Connect to the robot'));
    // tool/check_iphone.mjs put the pretend robot's certificate into this build.
    expect(find.text('Robot certificate is built in'), findsOneWidget);
    expect(find.text('Open an X5 clip'), findsNothing);
    await tester.tap(find.text('Office Wi-Fi'));
    expect(find.widgetWithText(TextField, _address), findsOneWidget);
    await tester.enterText(find.byType(TextField).last, _password);
    FocusManager.instance.primaryFocus?.unfocus();
    await _shot(tester, '1-sign-in');
    await tester.ensureVisible(find.text('Sign in'));
    await tester.tap(find.text('Sign in'));
    await _see(tester, find.text('Connected'));
    await _see(tester, find.textContaining('example-yard'));
    await _shot(tester, '2-connected');
    await tester.tap(find.text('Maps'));
    await _see(tester, find.text('example-l1-20261221-140000'));
    await tester.tap(find.text('example-l1-20261221-140000'));
    await _see(tester, find.textContaining('Tracking jump'));
    await _shot(tester, '3-map');
    await tester.pageBack();
    await _see(tester, find.text('Sign out'));
    await tester.pump(const Duration(seconds: 1));
    await tester.tap(find.text('Sign out'));
    await _see(tester, find.text('Connect to the robot'));

    await tester.tap(find.text('Look around with sample data'));
    await _see(tester, find.text('Walking the route'));
    await _shot(tester, '4-robot');
    await tester.tap(find.text('Maps'));
    await _see(tester, find.text('Active'));
    await _shot(tester, '5-maps');
    await tester.tap(find.text('Runs'));
    await _see(tester, find.text('Example loop'));
    await _shot(tester, '6-runs');
    await tester.tap(find.text('Example loop').first);
    await _see(tester, find.text('Recordings'));
    await _shot(tester, '7-run');
    await tester.pageBack();
    await _see(tester, find.text('Close'));
    await tester.pump(const Duration(seconds: 1));
    await tester.tap(find.text('Close'));
    await _see(tester, find.text('Connect to the robot'));

    // The iPhone's own file picker. A test cannot see or tap it, so look at the picture to know that it opened.
    await tester.tap(find.text('Replace'));
    await tester.pump(const Duration(seconds: 15));
    await _shot(tester, '8-choose-certificate');
    expect(find.text('The file picker could not open.'), findsNothing);
  }, timeout: const Timeout(Duration(minutes: 5)));
}
