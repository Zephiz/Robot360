import 'package:flutter/services.dart';

/// The parts of the app that Android itself provides.
class Device {
  Device() {
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'wifiLost') onWifiLost?.call();
    });
  }

  static const _channel = MethodChannel('robot360/device');
  VoidCallback? onWifiLost;

  /// Keeps this app's traffic on Wi-Fi. False when the phone has no Wi-Fi connection.
  Future<bool> useWifi() async => await _call<bool>('useWifi') ?? false;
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
