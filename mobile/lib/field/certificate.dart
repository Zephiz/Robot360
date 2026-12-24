import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';

/// The robot's public certificate. The app trusts only this one for the robot, and never skips the check.
class RobotCertificate {
  RobotCertificate._(this.pem, this._der) : _limits = AddressLimits.find(_der);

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
    final certificate = RobotCertificate._(_pem(der), der);
    try {
      certificate.context();
    } on Object {
      throw problem;
    }
    return certificate;
  }

  final String pem;
  final Uint8List _der;
  final AddressLimits? _limits;

  /// Whether the robot's certificate may be used for this address at all.
  bool covers(String address) => _limits?.allow(address) ?? true;

  /// The robot's addresses that the certificate names one by one. Empty when it has no such list.
  List<String> get addresses => _limits?.single ?? const [];

  SecurityContext context() =>
      SecurityContext(withTrustedRoots: false)
        ..setTrustedCertificatesBytes(ascii.encode(_limits == null ? pem : _pem(_limits.without)));

  static String _pem(List<int> der) {
    final body = base64.encode(der).replaceAllMapped(RegExp('.{1,64}'), (m) => '${m[0]}\n');
    return '-----BEGIN CERTIFICATE-----\n$body-----END CERTIFICATE-----\n';
  }

  /// SHA-256, to compare with the fingerprint in the team's private notes.
  String get fingerprint =>
      sha256.convert(_der).bytes.map((b) => b.toRadixString(16).padLeft(2, '0').toUpperCase()).join(':');
}

/// The IP addresses that the robot's certificate limits itself to (X.509 name constraints).
///
/// The TLS library in Flutter refuses every certificate with such a limit, because it cannot check one for
/// IP addresses. So it gets the same certificate [without] the limit, and [RobotCertificate.covers] checks
/// the address before anything is sent. The library still checks everything else: the robot's certificate
/// must be signed with this certificate's key, be in date and name the address.
class AddressLimits {
  AddressLimits._(this._allowed, this.without);

  /// Pairs of an address and its mask, four bytes each.
  final List<Uint8List> _allowed;
  final Uint8List without;

  List<String> get single => [
    for (final a in _allowed)
      if (a.skip(4).every((mask) => mask == 255)) a.take(4).join('.'),
  ];

  bool allow(String address) {
    final ip = InternetAddress.tryParse(address)?.rawAddress;
    if (ip == null || ip.length != 4) return false;
    return _allowed.any((a) => [0, 1, 2, 3].every((i) => ip[i] & a[4 + i] == a[i] & a[4 + i]));
  }

  /// Null when the certificate has no such limit, or one of another kind, which is left to the library.
  static AddressLimits? find(Uint8List der) {
    try {
      final [body, ...signature] = _Der.read(der).single.children;
      final fields = body.children;
      final extensions = fields.last.children.single.children;
      final limit = extensions.where((e) => _same(e.children.first.content, const [0x55, 0x1D, 0x1E])).single;
      final permitted = _Der.read(limit.children.last.content).single.children.single;
      final names = [for (final n in permitted.children) n.children.single];
      if (fields.last.tag != 0xA3 || permitted.tag != 0xA0) return null;
      if (names.isEmpty || names.any((n) => n.tag != 0x87 || n.content.length != 8)) return null;
      final kept = [
        for (final e in extensions)
          if (e != limit) e.bytes,
      ];
      final rest = [for (final f in fields.take(fields.length - 1)) f.bytes];
      return AddressLimits._(
        [for (final n in names) n.content],
        _Der.write(0x30, [
          _Der.write(0x30, [
            ...rest,
            _Der.write(0xA3, [_Der.write(0x30, kept)]),
          ]),
          for (final s in signature) s.bytes,
        ]),
      );
    } on Object {
      return null;
    }
  }

  static bool _same(List<int> a, List<int> b) =>
      a.length == b.length && [for (var i = 0; i < a.length; i++) a[i] == b[i]].every((same) => same);
}

/// One value in the binary form of a certificate (DER): a tag, a length and the content.
class _Der {
  _Der(this.tag, this.bytes, this.content);
  final int tag;
  final Uint8List bytes, content;

  List<_Der> get children => read(content);

  static List<_Der> read(Uint8List from) {
    final found = <_Der>[];
    for (var at = 0; at < from.length;) {
      var start = at + 2, length = from[at + 1];
      if (length > 0x80) {
        start += length - 0x80;
        length = from.sublist(at + 2, start).fold(0, (all, b) => all << 8 | b);
      }
      final end = start + length;
      found.add(_Der(from[at], from.sublist(at, end), from.sublist(start, end)));
      at = end;
    }
    return found;
  }

  static Uint8List write(int tag, List<List<int>> parts) {
    final content = [for (final p in parts) ...p];
    final size = [for (var n = content.length; n > 0; n >>= 8) n & 0xFF].reversed.toList();
    final length = content.length < 0x80 ? [content.length] : [0x80 + size.length, ...size];
    return Uint8List.fromList([tag, ...length, ...content]);
  }
}
