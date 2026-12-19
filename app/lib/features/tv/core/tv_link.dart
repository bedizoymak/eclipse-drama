// Direct local links to the Eclipse Stream TV app (no server relay).
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'tv_protocol.dart';

/// One bidirectional message pipe to a TV app.
abstract class TvLink {
  /// e.g. "Smart View ws:8001" or "ters bağlantı".
  String get label;
  String get ip;
  Stream<Map<String, dynamic>> get messages;
  void send(Map<String, dynamic> msg);
  Future<void> close();

  /// Completes when the link is gone (TV app closed, Wi-Fi lost, ...).
  Future<void> get done;
}

Map<String, dynamic>? _decode(Object? data) {
  try {
    final v = data is String ? jsonDecode(data) : data;
    return v is Map ? v.cast<String, dynamic>() : null;
  } catch (_) {
    return null;
  }
}

/// Samsung MSF channel on the TV (port 8001, or the secure 8002 that newer
/// models require; the TV may ask once to allow this phone and then issues a
/// Samsung token, reported through [onSamsungToken]).
class MsfLink implements TvLink {
  MsfLink._(this._ws, Stream<Object?> incoming, this.ip, this.label, this._me) {
    _sub = incoming.listen(_onFrame, onDone: _finish);
  }

  final WebSocket _ws;
  @override
  final String ip;
  @override
  final String label;
  final String _me;
  String? _tv; // the TV app's client id, learnt from its first reply
  late final StreamSubscription _sub;
  final _out = StreamController<Map<String, dynamic>>.broadcast();
  final _done = Completer<void>();

  static Future<MsfLink> connect(
    String ip, {
    String name = 'iPhone',
    String? samsungToken,
    void Function(String token)? onSamsungToken,
    Duration timeout = const Duration(seconds: 5),
    int port = kMsfPort,
    int securePort = kMsfSecurePort,
    bool trySecure = true,
  }) async {
    final q = 'name=${Uri.encodeQueryComponent(name)}';
    Object? lastError;
    final attempts = <(String, String)>[
      ('ws://$ip:$port/api/v2/channels/$kTvChannel?$q', 'Smart View ws:$port'),
      if (trySecure)
        (
          'wss://$ip:$securePort/api/v2/channels/$kTvChannel?$q'
              '${samsungToken != null ? '&token=$samsungToken' : ''}',
          'Smart View wss:$securePort'
        ),
    ];
    for (final (url, label) in attempts) {
      try {
        // The TV serves a self-signed certificate on 8002; it is only ever
        // reached on the local network address the user picked.
        final client = HttpClient()
          ..connectionTimeout = timeout
          ..badCertificateCallback = (_, host, __) => host == ip;
        final ws = await WebSocket.connect(url, customClient: client)
            .timeout(timeout);
        // A WebSocket can be listened to once: one subscription feeds a
        // broadcast stream used for the handshake and then by the link.
        final incoming = StreamController<Object?>.broadcast();
        ws.listen(incoming.add,
            onDone: incoming.close, onError: (_) => incoming.close());
        final hello = await incoming.stream
            .map(_decode)
            .where((m) =>
                m != null &&
                (m['event'] == 'ms.channel.connect' ||
                    m['event'] == 'ms.channel.unauthorized' ||
                    m['event'] == 'ms.channel.timeOut'))
            .cast<Map<String, dynamic>?>()
            .first
            .timeout(timeout, onTimeout: () => null)
            .catchError((_) => null);
        if (hello == null || hello['event'] != 'ms.channel.connect') {
          await ws.close();
          lastError = hello?['event'] ?? 'no_connect';
          continue;
        }
        final data = (hello['data'] as Map?)?.cast<String, dynamic>() ?? {};
        final token = data['token'];
        if (token is String && token.isNotEmpty) onSamsungToken?.call(token);
        return MsfLink._(ws, incoming.stream, ip, label, '${data['id']}');
      } catch (e) {
        lastError = e;
      }
    }
    throw TvProtocolException('msf_unavailable:$lastError');
  }

  void _onFrame(Object? d) {
    final m = _decode(d);
    if (m == null) return;
    final event = m['event'];
    if (event == kTvEvent) {
      final from = '${m['from']}';
      if (from == _me) return;
      final msg = _decode(m['data']);
      if (msg == null) return;
      if (_tv == null && msg['t'] == 'welcome') _tv = from;
      if (_tv != null && from != _tv) return; // only listen to our TV app
      _out.add(msg);
    } else if (event == 'ms.channel.clientDisconnect') {
      final id = '${(m['data'] as Map?)?['id']}';
      if (id == _tv) _finish(); // the TV app left the channel
    }
  }

  @override
  Stream<Map<String, dynamic>> get messages => _out.stream;

  @override
  void send(Map<String, dynamic> msg) {
    if (_done.isCompleted) return;
    _ws.add(jsonEncode({
      'method': 'ms.channel.emit',
      'params': {
        'event': kTvEvent,
        'data': jsonEncode(msg),
        // Until the TV app answered, reach whoever hosts the channel; after
        // that, talk to the TV app only.
        'to': _tv ?? 'broadcast',
      },
    }));
  }

  void _finish() {
    if (_done.isCompleted) return;
    _done.complete();
    _out.close();
    _sub.cancel();
    _ws.close();
  }

  @override
  Future<void> close() async => _finish();

  @override
  Future<void> get done => _done.future;
}

/// The TV app dialled this phone (used when the MSF channel is blocked).
class ReverseLink implements TvLink {
  ReverseLink(this._ws, this.ip) {
    _ws.listen((d) {
      final m = _decode(d);
      if (m != null) _out.add(m);
    }, onDone: _finish, onError: (_) => _finish());
  }

  final WebSocket _ws;
  @override
  final String ip;
  @override
  String get label => 'ters bağlantı ($ip)';
  final _out = StreamController<Map<String, dynamic>>.broadcast();
  final _done = Completer<void>();

  @override
  Stream<Map<String, dynamic>> get messages => _out.stream;
  @override
  void send(Map<String, dynamic> msg) {
    if (!_done.isCompleted) _ws.add(jsonEncode(msg));
  }

  void _finish() {
    if (_done.isCompleted) return;
    _done.complete();
    _out.close();
    _ws.close();
  }

  @override
  Future<void> close() async => _finish();
  @override
  Future<void> get done => _done.future;
}
