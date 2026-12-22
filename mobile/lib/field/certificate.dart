import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';

/// The robot's public certificate. The app trusts only this one for the robot, and never skips the check.
class RobotCertificate {
  RobotCertificate._(this.pem, this._der);

  /// Reads a certificate file, as text (PEM) or in its binary form (DER).
  factory RobotCertificate.read(List<int> bytes) {
    const problem = FormatException('That file is not a certificate.');
    final text = latin1.decode(bytes);
    if (text.contains('PRIVATE KEY')) {
      throw const FormatException('That file holds a private key. Choose the public certificate instead.');
    }
    final Uint8List der;
    if (text.contains('-----BEGIN')) {
      final blocks = RegExp(r'-----BEGIN CERTIFICATE-----([^-]+)-----END CERTIFICATE-----')
          .allMatches(text)
          .toList();
      if (blocks.length != 1) throw problem;
      try {
        der = base64.decode(blocks.single[1]!.replaceAll(RegExp(r'\s'), ''));
      } on FormatException {
        throw problem;
      }
    } else {
      der = Uint8List.fromList(bytes);
    }
    final body = base64.encode(der).replaceAllMapped(RegExp('.{1,64}'), (m) => '${m[0]}\n');
    final certificate = RobotCertificate._(
      '-----BEGIN CERTIFICATE-----\n$body-----END CERTIFICATE-----\n',
      der,
    );
    try {
      certificate.context();
    } on Object {
      throw problem;
    }
    return certificate;
  }

  final String pem;
  final Uint8List _der;

  SecurityContext context() =>
      SecurityContext(withTrustedRoots: false)..setTrustedCertificatesBytes(ascii.encode(pem));

  /// SHA-256, to compare with the fingerprint in the team's private notes.
  String get fingerprint =>
      sha256.convert(_der).bytes.map((b) => b.toRadixString(16).padLeft(2, '0').toUpperCase()).join(':');
}
