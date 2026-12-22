import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

import 'field/certificate.dart';

/// What the app keeps on the phone: the last address and the robot's public certificate.
/// The password and the sign-in are never saved.
class Settings {
  Settings(this._store);
  final SharedPreferences _store;

  String get address => _store.getString('address') ?? '';
  Future<void> saveAddress(String value) => _store.setString('address', value);

  RobotCertificate? get certificate {
    final pem = _store.getString('certificate');
    if (pem == null) return null;
    try {
      return RobotCertificate.read(ascii.encode(pem));
    } on FormatException {
      return null;
    }
  }

  Future<void> saveCertificate(RobotCertificate value) => _store.setString('certificate', value.pem);
}
