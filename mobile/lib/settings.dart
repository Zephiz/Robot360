import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'field/certificate.dart';

/// What the app keeps on the phone: the last address and the robot's public certificate.
/// The password and the sign-in are never saved.
class Settings {
  Settings(this._store, {this.builtIn});
  final SharedPreferences _store;

  /// The certificate this build carries, if any.
  final RobotCertificate? builtIn;

  String get address => _store.getString('address') ?? '';
  Future<void> saveAddress(String value) => _store.setString('address', value);

  /// The certificate chosen on this phone, or else the built-in one. A choice only counts against the
  /// built-in certificate it replaced, so a new build with a renewed certificate works by itself.
  RobotCertificate? get certificate {
    final pem = _store.getString('certificate');
    if (pem == null) return builtIn;
    if (builtIn != null && _store.getString('certificateReplaced') != builtIn!.fingerprint) return builtIn;
    try {
      return RobotCertificate.read(ascii.encode(pem));
    } on FormatException {
      return builtIn;
    }
  }

  Future<void> saveCertificate(RobotCertificate value) async {
    await _store.setString('certificate', value.pem);
    await _store.setString('certificateReplaced', builtIn?.fingerprint ?? '');
  }

  Future<void> useBuiltIn() => _store.remove('certificate');
}

/// The robot's certificate from this build, or null in a build without one. See assets/robot/README.md.
Future<RobotCertificate?> loadBuiltInCertificate(AssetBundle bundle) async {
  try {
    return RobotCertificate.read(Uint8List.sublistView(await bundle.load('assets/robot/robot.cer')));
  } on Object {
    return null;
  }
}
