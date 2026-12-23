import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'certificate.dart';
import 'models.dart';
import 'source.dart';

const fieldPort = 8388;

/// The address alone, when someone pastes Field's link from the browser.
String plainAddress(String text) =>
    RegExp('^https://(.*?)(:$fieldPort)?(/.*)?\$').firstMatch(text.trim())?[1] ??
    text.trim().replaceFirst(RegExp(':$fieldPort\$'), '');

/// Private IPv4 addresses only, like Field's own connection page.
bool isRobotAddress(String text) {
  final parts = text.split('.');
  if (parts.length != 4) return false;
  final n = [for (final p in parts) RegExp(r'^(0|[1-9]\d{0,2})$').hasMatch(p) ? int.parse(p) : 256];
  if (n.any((v) => v > 255)) return false;
  return n[0] == 10 || (n[0] == 192 && n[1] == 168) || (n[0] == 172 && n[1] >= 16 && n[1] <= 31);
}

/// Reads from Field on the robot over its private HTTPS address.
///
/// The only requests that change anything are signing in and out. Every other request is one of the
/// reads listed in [_reads], so no screen can start, stop, move or delete something by mistake.
class FieldClient implements FieldSource {
  FieldClient(
    this.address,
    this._certificate, {
    this.port = fieldPort,
    this.wait = const Duration(seconds: 12),
    String? wifi,
  }) : _http = HttpClient(context: _certificate.context()) {
    if (wifi != null) {
      final context = _certificate.context();
      _http.connectionFactory = (uri, _, _) => _connectFrom(wifi, uri, context);
    }
    _http
      ..connectionTimeout = const Duration(seconds: 6)
      ..findProxy = ((_) => 'DIRECT')
      ..userAgent = null;
  }

  static const _reads = {
    '/status': {''},
    '/routes': {'overview', 'grid', 'runs', 'view'},
    '/library': {'list', 'mapTrace'},
  };
  // The largest floor plan Field sends is 2,048 pixels per side, one byte each.
  static const _maxBytes = 8 * 1024 * 1024;

  /// Starts a connection from the address this device has on the network called [wifi]. It then cannot
  /// leave over mobile data, and without Wi-Fi there is no address to start from.
  static Future<ConnectionTask<Socket>> _connectFrom(String wifi, Uri uri, SecurityContext trusted) async {
    final networks = await NetworkInterface.list(type: InternetAddressType.IPv4, includeLoopback: true);
    final from = networks.where((n) => n.name == wifi).firstOrNull?.addresses.firstOrNull;
    if (from == null) throw FieldProblem.leftWifi;
    final connecting = await Socket.startConnect(uri.host, uri.port, sourceAddress: from);
    Socket? open;
    return ConnectionTask.fromSocket(
      connecting.socket.then((s) => SecureSocket.secure(open = s, host: uri.host, context: trusted)),
      () {
        connecting.cancel();
        open?.destroy();
      },
    );
  }

  final String address;
  final RobotCertificate _certificate;
  final int port;
  final Duration wait;
  final HttpClient _http;
  String? _session;

  String get _origin => 'https://$address:$port';

  @override
  String get name => address;
  @override
  bool get isSample => false;

  /// Asks only to watch, so the device in control keeps it. Versions of Field that do not know `watch`
  /// ignore it and sign out the device that used Field before.
  Future<void> signIn(String password) async {
    final reply = await _send('POST', '/pair', body: {'code': password, 'watch': true});
    if (reply.status == HttpStatus.unauthorized) {
      throw FieldProblem(reply.error ?? 'Check the robot account password.');
    }
    reply.check();
    _session = reply.session ?? (throw const FieldProblem('The robot did not accept this sign-in.'));
  }

  @override
  Future<void> signOut() async {
    if (_session == null) return;
    try {
      await _send('POST', '/unpair', body: const {});
    } on FieldProblem {
      // Out of reach. The sign-in ends by itself after 12 hours, or when another device signs in.
    } finally {
      _session = null;
    }
  }

  @override
  Future<RobotState> state() async {
    final status = (await _read('/status')).json();
    if (status['hasRoutes'] != true) return RobotState(status);
    return RobotState(status, (await _read('/routes', {'op': 'overview'})).json());
  }

  @override
  Future<List<MapItem>> maps() async =>
      MapItem.list((await _read('/library', {'op': 'list', 'id': 'maps'})).json());

  @override
  Future<MapPaths> mapPaths(MapItem map) async =>
      MapPaths((await _read('/library', {'op': 'mapTrace', 'id': map.id})).json());

  @override
  Future<FloorPlan> floorPlan(String map) async {
    final reply = await _read('/routes', {'op': 'grid', 'map': map});
    num header(String name, [num? missing]) =>
        num.tryParse(reply.headers.value(name) ?? '') ??
        missing ??
        (throw const FieldProblem('The robot sent a floor plan without its size.'));
    final origin = (reply.headers.value('x-grid-origin') ?? '').split(',').map(double.tryParse).toList();
    if (origin.length < 2 || origin[0] == null || origin[1] == null) {
      throw const FieldProblem('The robot sent a floor plan without its position.');
    }
    final height = header('x-grid-height').toInt();
    try {
      return FloorPlan(
        width: header('x-grid-width').toInt(),
        height: height,
        pixels: reply.bytes,
        resolution: header('x-grid-resolution').toDouble(),
        originX: origin[0]!,
        originY: origin[1]!,
        step: header('x-grid-step', 1).toInt(),
        sourceHeight: header('x-source-height', height).toInt(),
      );
    } on FormatException catch (e) {
      throw FieldProblem(e.message);
    }
  }

  @override
  Future<List<RunSummary>?> runs() async {
    final reply = await _read('/routes', {'op': 'runs'}, HttpStatus.badRequest);
    return reply.status == HttpStatus.badRequest ? null : RunSummary.list(reply.json());
  }

  @override
  Future<RunDetail> run(String id) async =>
      RunDetail((await _read('/routes', {'op': 'view', 'id': id})).json());

  Future<_Reply> _read(String path, [Map<String, String> query = const {}, int? allow]) async {
    if (!(_reads[path]?.contains(query['op'] ?? '') ?? false)) {
      throw ArgumentError('Not a read: $path $query');
    }
    final reply = await _send('GET', path, query: query);
    if (reply.status != allow) reply.check();
    return reply;
  }

  Future<_Reply> _send(
    String method,
    String path, {
    Map<String, String> query = const {},
    Object? body,
  }) async {
    if (method != 'GET' && path != '/pair' && path != '/unpair') {
      throw ArgumentError('Not allowed: $method $path');
    }
    if (!_certificate.covers(address)) {
      throw FieldProblem(
        'The chosen certificate is not for $address. Check the address and the certificate.',
      );
    }
    final uri = Uri.https('$address:$port', path, query.isEmpty ? null : query);
    HttpClientRequest? request;
    try {
      return await () async {
        final sent = request = await _http.openUrl(method, uri);
        sent.followRedirects = false;
        if (_session != null) sent.headers.set(HttpHeaders.cookieHeader, '__Host-field=$_session');
        if (body != null) {
          final bytes = utf8.encode(jsonEncode(body));
          sent.headers
            ..set('Origin', _origin)
            ..set(HttpHeaders.contentTypeHeader, 'application/json')
            ..set('X-Field', 'mapping')
            ..contentLength = bytes.length;
          sent.add(bytes);
        }
        final reply = await sent.close();
        final bytes = BytesBuilder(copy: false);
        await for (final chunk in reply) {
          bytes.add(chunk);
          if (bytes.length > _maxBytes) {
            throw const FieldProblem('The robot sent more than expected.');
          }
        }
        return _Reply(reply.statusCode, reply.headers, bytes.takeBytes());
      }().timeout(wait);
    } on HandshakeException {
      throw FieldProblem(
        'This is not the robot this certificate belongs to, or the certificate has expired. '
        'Nothing was sent to $address. Check the address and the certificate.',
      );
    } on TimeoutException {
      request?.abort();
      throw const FieldProblem('The robot did not answer in time.', unreachable: true);
    } on IOException {
      throw FieldProblem(
        'Cannot reach the robot at $address. Check that the phone is on the right Wi-Fi.',
        unreachable: true,
      );
    }
  }

  @override
  void close() => _http.close(force: true);
}

class _Reply {
  _Reply(this.status, this.headers, this.bytes);
  final int status;
  final HttpHeaders headers;
  final Uint8List bytes;

  String? get session =>
      RegExp(r'__Host-field=([a-f0-9]+)')
          .firstMatch(headers[HttpHeaders.setCookieHeader]?.join(';') ?? '')?[1];

  Json? get _body {
    try {
      final body = jsonDecode(utf8.decode(bytes));
      return body is Json ? body : null;
    } on FormatException {
      return null;
    }
  }

  String? get error => _body?['error'] is String ? _body!['error'] as String : null;

  /// Newer versions of Field say when another device replaced this one.
  bool get _takenOver => _body?['takenOver'] is num;

  void check() {
    if (status == HttpStatus.ok) return;
    if (status == HttpStatus.unauthorized) {
      throw FieldProblem(
        _takenOver
            ? 'Another device signed in and took over. That did not stop anything on the robot.'
            : 'You are signed out. This happens after 12 hours, or when another device signs in.',
        signedOut: true,
      );
    }
    throw FieldProblem(error ?? 'The robot could not answer (code $status).');
  }

  Json json() {
    try {
      return jsonDecode(utf8.decode(bytes)) as Json;
    } on Object {
      throw const FieldProblem('The robot sent an answer the app does not understand.');
    }
  }
}
