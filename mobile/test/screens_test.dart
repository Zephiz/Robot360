import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:robot360_field/device.dart';
import 'package:robot360_field/field/models.dart';
import 'package:robot360_field/field/sample.dart';
import 'package:robot360_field/field/source.dart';
import 'package:robot360_field/main.dart';
import 'package:robot360_field/settings.dart';
import 'package:shared_preferences/shared_preferences.dart';

// Set SHOTS to a folder to save a picture of every screen.
final _shots = Platform.environment['SHOTS'];

/// The sample, with an answer or a problem put in its place.
class Fake extends SampleField {
  // A bundle of its own, because the shared one keeps answers that belong to an earlier test's clock.
  Fake() : super(PlatformAssetBundle());

  FieldProblem? problem;
  bool signedOut = false;

  /// The run stopped without the robot confirming it, as newer versions of Field report.
  String unconfirmed = '';

  @override
  bool get isSample => false;
  @override
  Future<RobotState> state() async {
    if (problem != null) throw problem!;
    if (unconfirmed.isEmpty) return super.state();
    final overview =
        jsonDecode(await PlatformAssetBundle().loadString('assets/sample/overview.json')) as Json;
    (overview['run'] as Json).addAll({
      'status': 'stopped',
      'unconfirmed': unconfirmed,
      'lastError': unconfirmed,
    });
    return RobotState({'hasRoutes': true}, overview..['active'] = false);
  }

  @override
  Future<void> signOut() async => signedOut = true;
}

Future<void> _open(
  WidgetTester tester, {
  FieldSource? source,
  bool dark = false,
  Size size = const Size(411, 915),
}) async {
  tester.view.physicalSize = size * 2;
  tester.view.devicePixelRatio = 2;
  tester.platformDispatcher.platformBrightnessTestValue = dark ? Brightness.dark : Brightness.light;
  addTearDown(tester.view.reset);
  addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
  SharedPreferences.setMockInitialValues({});
  final settings = Settings(await SharedPreferences.getInstance());
  await tester.pumpWidget(
    RepaintBoundary(
      key: const Key('shot'),
      child: FieldApp(settings: settings, device: Device(), canOpenClips: true, source: source),
    ),
  );
  await _settle(tester);
}

/// Lets sample files load and floor plans decode, which happen outside the test's own clock.
Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 6; i++) {
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 25)));
    await tester.pump(const Duration(milliseconds: 120));
  }
}

Future<void> _shot(WidgetTester tester, String name) async {
  if (_shots == null) return;
  final box = tester.renderObject<RenderRepaintBoundary>(find.byKey(const Key('shot')));
  await tester.runAsync(() async {
    final image = await box.toImage(pixelRatio: 2);
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    File('$_shots/$name.png').writeAsBytesSync(bytes!.buffer.asUint8List());
  });
}

void main() {
  final clips = <List<Object?>>[];
  setUpAll(() async {
    final fonts = '${Platform.environment['FLUTTER_ROOT']}/bin/cache/artifacts/material_fonts';
    for (final (family, files) in [
      ('Roboto', ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf']),
      ('MaterialIcons', ['MaterialIcons-Regular.otf']),
    ]) {
      final loader = FontLoader(family);
      for (final f in files) {
        final file = File('$fonts/$f');
        if (file.existsSync()) loader.addFont(file.readAsBytes().then(ByteData.sublistView));
      }
      await loader.load();
    }
  });
  setUp(() {
    clips.clear();
    rootBundle.clear();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('robot360/device'),
      (call) async {
        if (call.method == 'openClips') clips.add((call.arguments as Map)['names'] as List<Object?>);
        return null;
      },
    );
  });

  testWidgets('sign-in says what is missing and what it does to the G20', (tester) async {
    await _open(tester);
    expect(find.textContaining('signs out the G20'), findsOneWidget);
    await _shot(tester, '1-connect');
    await tester.tap(find.text('Robot hotspot'));
    await tester.tap(find.text('Sign in'));
    await tester.pump();
    expect(find.text('Choose the robot’s certificate first.'), findsOneWidget);
  });

  testWidgets('the sample shows the robot, maps and runs', (tester) async {
    await _open(tester);
    await tester.scrollUntilVisible(
      find.text('Look around with sample data'),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.tap(find.text('Look around with sample data'));
    await _settle(tester);
    expect(find.text('Sample data. No robot is connected.'), findsOneWidget);
    expect(find.text('Walking the route'), findsOneWidget);
    await _shot(tester, '2-robot');

    await tester.tap(find.text('Maps'));
    await _settle(tester);
    expect(find.text('Active'), findsOneWidget);
    await _shot(tester, '3-maps');
    await tester.tap(find.text('example-l1-20261221-140000'));
    await _settle(tester);
    expect(find.textContaining('Tracking jump'), findsOneWidget);
    await _shot(tester, '4-map');
    await tester.pageBack();
    await _settle(tester);

    await tester.tap(find.text('Runs'));
    await _settle(tester);
    await _shot(tester, '5-runs');
    await tester.tap(find.text('Example walk'));
    await _settle(tester);
    await _shot(tester, '6-run');
    final open = find.text('Open the X5 clip in 360');
    await tester.scrollUntilVisible(open, 200, scrollable: find.byType(Scrollable).last);
    await tester.tap(open);
    await tester.pump();
    expect(clips.single.single, endsWith('.insv'));
  });

  testWidgets('an old answer is never shown as the present', (tester) async {
    final robot = Fake();
    await _open(tester, source: robot);
    expect(find.text('Connected'), findsOneWidget);
    robot.problem = const FieldProblem('The robot did not answer in time.', unreachable: true);
    await tester.pump(const Duration(seconds: 3));
    await _settle(tester);
    expect(find.textContaining('may still be moving or recording'), findsOneWidget);
    expect(find.text('Unknown until the robot answers'), findsOneWidget);
    expect(find.textContaining('Last answer'), findsOneWidget);
    await _shot(tester, '7-lost');
    robot.problem = null;
    await tester.pump(const Duration(seconds: 3));
    await _settle(tester);
    expect(find.text('Connected'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a stop the robot did not confirm is not shown as stopped', (tester) async {
    const warning = 'The robot did not confirm the stop.';
    await _open(tester, source: Fake()..unconfirmed = warning);
    expect(find.text('The robot may still be moving'), findsOneWidget);
    expect(find.text('Stop not confirmed'), findsOneWidget);
    expect(find.text(warning), findsOneWidget);
    expect(find.text('Stopped'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('being signed out leads back to sign-in and stops asking', (tester) async {
    final robot = Fake()..problem = const FieldProblem('You are signed out.', signedOut: true);
    await _open(tester, source: robot);
    await tester.tap(find.text('Sign in again'));
    await _settle(tester);
    expect(find.text('Connect to the robot'), findsOneWidget);
    expect(robot.signedOut, true);
  });

  for (final (name, size, dark) in [
    ('small phone', const Size(320, 568), false),
    ('dark', const Size(411, 915), true),
    ('G20 landscape', const Size(960, 540), false),
  ]) {
    testWidgets('fits: $name', (tester) async {
      await _open(tester, source: SampleField(PlatformAssetBundle()), size: size, dark: dark);
      await _shot(tester, '8-${name.replaceAll(' ', '-')}');
      await tester.tap(find.text('Runs'));
      await _settle(tester);
      await tester.tap(find.text('Example loop').first);
      await _settle(tester);
      expect(tester.takeException(), isNull);
      await _shot(tester, '9-run-${name.replaceAll(' ', '-')}');
    });
  }
}
