import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'device.dart';
import 'field/sample.dart';
import 'field/source.dart';
import 'screens/connect.dart';
import 'screens/home.dart';
import 'session.dart';
import 'settings.dart';
import 'theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final device = Device();
  runApp(
    FieldApp(
      settings: Settings(
        await SharedPreferences.getInstance(),
        builtIn: await loadBuiltInCertificate(rootBundle),
      ),
      device: device,
      canOpenClips: await device.canOpenClips(),
    ),
  );
}

class FieldApp extends StatefulWidget {
  const FieldApp({
    super.key,
    required this.settings,
    required this.device,
    this.canOpenClips = false,
    this.source,
  });
  final Settings settings;
  final Device device;
  final bool canOpenClips;

  /// Opens straight on this source. Used by tests.
  final FieldSource? source;

  @override
  State<FieldApp> createState() => _FieldAppState();
}

class _FieldAppState extends State<FieldApp> {
  Session? _session;

  @override
  void initState() {
    super.initState();
    widget.device.onWifiLost = () => _session?.lostWifi();
    if (widget.source != null) _session = Session(widget.source!);
  }

  void _open(FieldSource source) => setState(() => _session = Session(source));

  Future<void> _leave() async {
    final session = _session;
    if (session == null) return;
    final use = widget.device.wifiUses;
    setState(() => _session = null);
    await session.source.signOut();
    session.dispose();
    if (widget.device.wifiUses == use) await widget.device.releaseWifi();
  }

  @override
  void dispose() {
    _session?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final session = _session;
    final openClips = widget.canOpenClips ? widget.device.openClips : null;
    return MaterialApp(
      // A new navigator when signing in or out, so no robot screen stays open behind the sign-in.
      key: ObjectKey(session),
      title: 'Robot360 Field',
      debugShowCheckedModeBanner: false,
      theme: appTheme(Brightness.light),
      darkTheme: appTheme(Brightness.dark),
      home: session == null
          ? ConnectScreen(
              settings: widget.settings,
              device: widget.device,
              openClips: openClips,
              onSignedIn: _open,
              onSample: () => _open(SampleField()),
            )
          : HomeScreen(session: session, openClips: openClips, onLeave: _leave),
    );
  }
}
