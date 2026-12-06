// Reverse transport: while the TV screen is open the phone listens on
// kPhonePort; a TV app whose Smart View channel is unavailable finds the phone
// (GET /eclipse-drama-remote) and opens a WebSocket to /ws.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'tv_link.dart';
import 'tv_protocol.dart';

class PhoneServer {
  PhoneServer._(this._server);

  final HttpServer _server;
  final _links = StreamController<ReverseLink>.broadcast();

  int get port => _server.port;
  Stream<ReverseLink> get links => _links.stream;

  static Future<PhoneServer> start(
      {int port = kPhonePort, String name = 'iPhone'}) async {
    HttpServer? s;
    for (var p = port; p < port + 3 && s == null; p++) {
      try {
        s = await HttpServer.bind(InternetAddress.anyIPv4, p, shared: true);
      } catch (_) {
        if (port == 0) rethrow;
      }
    }
    if (s == null) throw const TvProtocolException('phone_port_busy');
    final server = PhoneServer._(s);
    s.listen((req) => server._handle(req, name));
    return server;
  }

  Future<void> _handle(HttpRequest req, String name) async {
    final res = req.response;
    res.headers.set('access-control-allow-origin', '*');
    if (req.uri.path == kPhoneProbePath) {
      res.headers.contentType = ContentType.json;
      res.write(jsonEncode({'app': 'eclipse-drama-remote', 'v': 1, 'name': name}));
      await res.close();
    } else if (req.uri.path == '/ws' &&
        WebSocketTransformer.isUpgradeRequest(req)) {
      final ip = req.connectionInfo?.remoteAddress.address ?? '';
      final ws = await WebSocketTransformer.upgrade(req);
      _links.add(ReverseLink(ws, ip));
    } else {
      res.statusCode = HttpStatus.notFound;
      await res.close();
    }
  }

  Future<void> close() async {
    await _links.close();
    await _server.close(force: true);
  }
}
