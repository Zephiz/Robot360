import 'package:flutter/services.dart';

/// The parts of the app that the phone itself provides: MainActivity.kt on Android, RobotDevice.swift on iPhone.
class Device {
  Device() {
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'wifiLost') onWifiLost?.call();
    });
  }

  static const _channel = MethodChannel('robot360/device');
  VoidCallback? onWifiLost;

  /// Keeps this app's traffic on Wi-Fi. False when the phone has no Wi-Fi connection.
  /// An iPhone also asks here whether the app may reach the robot at this address, and answers with the
  /// name of its Wi-Fi.
  Future<bool> useWifi(String address, int port) async {
    wifiUses++;
    final answer = await _call<Object>('useWifi', {'address': address, 'port': port});
    wifiName = answer is String ? answer : null;
    return answer is String || answer == true;
  }

  /// The network to connect through, after [useWifi]. Android keeps the whole app on Wi-Fi and leaves this
  /// empty. An iPhone has no such setting, so there every connection has to start from the Wi-Fi itself.
  String? wifiName;

  /// How often [useWifi] was called. Signing out can take a while, and a new sign-in may start meanwhile.
  /// The old one must then not release the Wi-Fi.
  int wifiUses = 0;
  Future<void> releaseWifi() => _call<void>('releaseWifi');

  /// The bytes of the file the person chose, or null when they went back.
  Future<Uint8List?> pickCertificate() => _call<Uint8List>('pickCertificate');

  /// Whether this build contains the X5 clip screen.
  Future<bool> canOpenClips() async => await _call<bool>('canOpenClips') ?? false;
  Future<void> openClips([List<String> names = const []]) => _call<void>('openClips', {'names': names});

  Future<T?> _call<T>(String method, [Object? arguments]) async {
    try {
      return await _channel.invokeMethod<T>(method, arguments);
    } on MissingPluginException {
      return null;
    }
  }
}
