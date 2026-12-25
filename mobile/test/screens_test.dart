import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:robot360_field/device.dart';
import 'package:robot360_field/field/certificate.dart';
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
  Future<void> signOut() async {
    await leaving?.future;
    signedOut = true;
  }

  /// Set to keep a sign-out waiting, as with a robot out of reach.
  Completer<void>? leaving;
}

/// A made-up certificate that names the robot's own addresses and one office address.
Uint8List _madeUpCertificate() {
  final made = Process.runSync('openssl', [
    ...['req', '-new', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
    ...['-keyout', '/dev/null', '-subj', '/CN=Example', '-days', '2', '-outform', 'DER', '-addext'],
    'nameConstraints=critical,${['10.0.0.2', '10.21.41.1', '10.21.31.106'].map((ip) => 'permitted;IP:$ip/255.255.255.255').join(',')}',
  ], stdoutEncoding: null);
  return Uint8List.fromList(made.stdout as List<int>);
}

/// The app's files, with the robot's certificate among them or not.
class _Files extends CachingAssetBundle {
  _Files(this.certificate);
  final Uint8List? certificate;

  @override
  Future<ByteData> load(String key) async => key == 'assets/robot/robot.cer' && certificate != null
      ? ByteData.sublistView(certificate!)
      : throw FlutterError('No such file: $key');
}

Future<void> _open(
  WidgetTester tester, {
  FieldSource? source,
  bool dark = false,
  Size size = const Size(411, 915),
  Device? device,
  Map<String, Object> saved = const {},
  RobotCertificate? builtIn,
}) async {
  tester.view.physicalSize = size * 2;
  tester.view.devicePixelRatio = 2;
  tester.platformDispatcher.platformBrightnessTestValue = dark ? Brightness.dark : Brightness.light;
  addTearDown(tester.view.reset);
  addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
  SharedPreferences.setMockInitialValues(saved);
  final settings = Settings(await SharedPreferences.getInstance(), builtIn: builtIn);
  await tester.pumpWidget(
    RepaintBoundary(
      key: const Key('shot'),
      child: FieldApp(settings: settings, device: device ?? Device(), canOpenClips: true, source: source),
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
  var released = 0;
  Object? wifi;
  Uint8List? picked;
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
    released = 0;
    wifi = null;
    rootBundle.clear();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('robot360/device'),
      (call) async {
        if (call.method == 'openClips') clips.add((call.arguments as Map)['names'] as List<Object?>);
        if (call.method == 'releaseWifi') released++;
        if (call.method == 'useWifi') return wifi;
        if (call.method == 'pickCertificate') return picked;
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

  testWidgets('signing in goes through the Wi-Fi that the phone names, or not at all', (tester) async {
    final made = Process.runSync('openssl', [
      ...['req', '-new', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
      ...['-keyout', '/dev/null', '-subj', '/CN=Example', '-days', '2'],
    ]);
    // Flutter's tests answer every request themselves. This one needs the real client.
    final pretend = HttpOverrides.current;
    HttpOverrides.global = null;
    addTearDown(() => HttpOverrides.global = pretend);
    await _open(tester, saved: {'certificate': made.stdout as String});
    await tester.enterText(find.byType(TextField).first, '10.0.0.2');
    for (final (answer, says) in [(false, 'is not on Wi-Fi'), ('no-such-wifi', 'left the Wi-Fi')]) {
      wifi = answer;
      await tester.enterText(find.byType(TextField).last, 'secret');
      await tester.pump();
      await tester.tap(find.text('Sign in'));
      await _settle(tester);
      expect(find.textContaining(says), findsOneWidget);
    }
    expect(released, 2);
  });

  testWidgets('a built-in certificate needs no file, and can be replaced and brought back', (tester) async {
    final builtIn = RobotCertificate.read(_madeUpCertificate());
    await _open(tester, builtIn: builtIn);
    expect(find.text('Robot certificate is built in'), findsOneWidget);
    expect(find.text('Use the built-in certificate'), findsNothing);
    await _shot(tester, '1-connect-built-in');
    await tester.tap(find.text('Office Wi-Fi'));
    expect(find.text('10.0.0.2'), findsOneWidget);
    await tester.tap(find.text('Sign in'));
    await tester.pump();
    expect(find.text('Enter the robot account password.'), findsOneWidget);

    picked = _madeUpCertificate();
    await tester.tap(find.text('Replace'));
    await _settle(tester);
    await tester.tap(find.text('It matches'));
    await _settle(tester);
    expect(find.text('Robot certificate is built in'), findsNothing);
    await tester.tap(find.text('Use the built-in certificate'));
    await _settle(tester);
    expect(find.text('Robot certificate is built in'), findsOneWidget);
  });

  test('the certificate comes from this build, unless another was chosen for this same build', () async {
    expect(await loadBuiltInCertificate(_Files(null)), isNull);
    expect(await loadBuiltInCertificate(_Files(Uint8List.fromList([1, 2, 3]))), isNull);
    final first = await loadBuiltInCertificate(_Files(_madeUpCertificate()));
    final renewed = await loadBuiltInCertificate(_Files(_madeUpCertificate()));
    final chosen = RobotCertificate.read(_madeUpCertificate());

    // Version 0.1.3 and older kept only the chosen certificate.
    SharedPreferences.setMockInitialValues({'certificate': chosen.pem});
    final store = await SharedPreferences.getInstance();
    String? used(RobotCertificate? builtIn) => Settings(store, builtIn: builtIn).certificate?.fingerprint;
    expect(used(null), chosen.fingerprint);
    expect(used(first), first!.fingerprint);

    await Settings(store, builtIn: first).saveCertificate(chosen);
    expect(used(first), chosen.fingerprint);
    expect(used(renewed), renewed!.fingerprint);
    expect(used(null), chosen.fingerprint);
  });

  testWidgets('a slow sign-out does not take the Wi-Fi from the next sign-in', (tester) async {
    for (final again in [false, true]) {
      released = 0;
      final device = Device();
      final robot = Fake()..leaving = Completer();
      await _open(tester, source: robot, device: device);
      await tester.tap(find.text('Sign out'));
      await tester.pump();
      expect(find.text('Connect to the robot'), findsOneWidget);
      if (again) await device.useWifi('10.0.0.2', 8388);
      robot.leaving!.complete();
      await _settle(tester);
      expect(robot.signedOut, isTrue);
      expect(released, again ? 0 : 1);
      await tester.pumpWidget(const SizedBox());
    }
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
