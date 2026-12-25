import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../device.dart';
import '../field/certificate.dart';
import '../field/client.dart';
import '../field/source.dart';
import '../settings.dart';
import '../widgets/parts.dart';

typedef OpenClips = Future<void> Function([List<String> names]);

// The robot's own addresses, the same on every robot of this model. The office address differs, so it is typed in.
const _hotspot = '10.21.41.1';
const _direct = '10.21.31.106';

class ConnectScreen extends StatefulWidget {
  const ConnectScreen({
    super.key,
    required this.settings,
    required this.device,
    required this.onSignedIn,
    required this.onSample,
    this.openClips,
    this.port = fieldPort,
  });
  final Settings settings;
  final Device device;
  final void Function(FieldSource) onSignedIn;
  final VoidCallback onSample;
  final OpenClips? openClips;
  final int port;

  @override
  State<ConnectScreen> createState() => _ConnectScreenState();
}

class _ConnectScreenState extends State<ConnectScreen> {
  late final _address = TextEditingController(text: widget.settings.address);
  final _password = TextEditingController();
  late RobotCertificate? _certificate = widget.settings.certificate;
  String? _problem;
  bool _busy = false;

  @override
  void dispose() {
    _address.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _chooseCertificate() async {
    try {
      final bytes = await widget.device.pickCertificate();
      if (bytes == null || !mounted) return;
      final read = RobotCertificate.read(bytes);
      final ok = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Trust this certificate?'),
          content: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 12,
              children: [
                const Text(
                  'Compare this fingerprint with the one in your private Field notes. If it differs, cancel.',
                ),
                SelectableText(read.fingerprint, style: const TextStyle(fontFamily: 'monospace')),
              ],
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
            FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('It matches')),
          ],
        ),
      );
      if (ok != true || !mounted) return;
      await widget.settings.saveCertificate(read);
      setState(() {
        _certificate = read;
        _problem = null;
      });
    } on FormatException catch (e) {
      setState(() => _problem = e.message);
    } on PlatformException catch (e) {
      setState(() => _problem = e.message ?? 'The file could not be opened.');
    }
  }

  Future<void> _useBuiltIn() async {
    await widget.settings.useBuiltIn();
    if (!mounted) return;
    setState(() {
      _certificate = widget.settings.certificate;
      _problem = null;
    });
  }

  Future<void> _signIn() async {
    final address = plainAddress(_address.text);
    final certificate = _certificate;
    final missing = !isRobotAddress(address)
        ? 'Enter the robot’s private address, such as $_hotspot.'
        : certificate == null
        ? 'Choose the robot’s certificate first.'
        : _password.text.isEmpty
        ? 'Enter the robot account password.'
        : null;
    if (missing != null) return setState(() => _problem = missing);
    setState(() {
      _busy = true;
      _problem = null;
    });
    FieldClient? client;
    var signedIn = false;
    try {
      final wifi = await widget.device.useWifi(address, widget.port);
      if (!wifi) {
        throw const FieldProblem(
          'The phone is not on Wi-Fi. Join the office Wi-Fi or the robot hotspot first.',
        );
      }
      client = FieldClient(address, certificate!, port: widget.port, wifi: widget.device.wifiName);
      await client.signIn(_password.text);
      signedIn = true;
      await widget.settings.saveAddress(address);
      _password.clear();
      widget.onSignedIn(client);
    } on FieldProblem catch (e) {
      if (mounted) setState(() => _problem = e.message);
    } on PlatformException catch (e) {
      if (mounted) setState(() => _problem = e.message ?? 'The phone could not use the Wi-Fi.');
    } finally {
      if (!signedIn) {
        client?.close();
        await widget.device.releaseWifi();
      }
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final certificate = _certificate;
    final builtIn = widget.settings.builtIn;
    final usesBuiltIn = certificate != null && certificate.fingerprint == builtIn?.fingerprint;
    // The office address is different at every site, so it comes from the certificate.
    final offices = [...?certificate?.addresses]..removeWhere(const [_hotspot, _direct].contains);
    return Scaffold(
      appBar: AppBar(title: const Text('Robot360 Field')),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 560),
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Section(
                  title: 'Connect to the robot',
                  children: [
                    const Text('First join the office Wi-Fi or the robot hotspot in your phone’s settings.'),
                    TextField(
                      controller: _address,
                      enabled: !_busy,
                      keyboardType: const TextInputType.numberWithOptions(decimal: true),
                      autocorrect: false,
                      decoration: const InputDecoration(labelText: 'Robot address', hintText: _hotspot),
                    ),
                    Wrap(
                      spacing: 8,
                      children: [
                        for (final (name, address) in [
                          for (final a in offices) (offices.length == 1 ? 'Office Wi-Fi' : a, a),
                          ('Robot hotspot', _hotspot),
                          ('Direct', _direct),
                        ])
                          ActionChip(
                            label: Text(name),
                            onPressed: _busy ? null : () => setState(() => _address.text = address),
                          ),
                      ],
                    ),
                    Row(
                      spacing: 12,
                      children: [
                        Icon(
                          certificate == null ? Icons.gpp_maybe_outlined : Icons.verified_user_outlined,
                          color: toneColor(context, certificate == null ? Tone.warn : Tone.good),
                        ),
                        Expanded(
                          child: Text(
                            certificate == null
                                ? 'Robot certificate needed (a .cer or .pem file)'
                                : usesBuiltIn
                                ? 'Robot certificate is built in'
                                : 'Certificate ${certificate.fingerprint.substring(0, 11)}…',
                          ),
                        ),
                        TextButton(
                          onPressed: _busy ? null : _chooseCertificate,
                          child: Text(certificate == null ? 'Choose' : 'Replace'),
                        ),
                      ],
                    ),
                    if (builtIn != null && !usesBuiltIn)
                      TextButton(
                        onPressed: _busy ? null : _useBuiltIn,
                        child: const Text('Use the built-in certificate'),
                      ),
                    TextField(
                      controller: _password,
                      enabled: !_busy,
                      obscureText: true,
                      autocorrect: false,
                      enableSuggestions: false,
                      onSubmitted: (_) => _signIn(),
                      decoration: const InputDecoration(labelText: 'Robot account password'),
                    ),
                    const Notice(
                      'Signing in here signs out the G20, or any other device using Field, unless the robot '
                      'has the newer Field that lets this phone watch.',
                    ),
                    if (_problem != null) Notice(_problem!, tone: Tone.bad),
                    SizedBox(
                      width: double.infinity,
                      child: FilledButton(
                        onPressed: _busy ? null : _signIn,
                        child: Text(_busy ? 'Connecting…' : 'Sign in'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                Section(
                  title: 'Without the robot',
                  children: [
                    if (widget.openClips != null)
                      SizedBox(
                        width: double.infinity,
                        child: FilledButton.tonal(
                          onPressed: () => widget.openClips!(),
                          child: const Text('Open an X5 clip'),
                        ),
                      ),
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton(
                        onPressed: widget.onSample,
                        child: const Text('Look around with sample data'),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
