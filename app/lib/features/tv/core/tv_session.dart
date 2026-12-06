// One conversation with a TV app over a TvLink: hello -> (pair) -> auth ->
// commands, with the TV's state streamed back. Pure Dart.
import 'dart:async';

import 'tv_link.dart';
import 'tv_protocol.dart';

/// Where pairing tokens are kept (iOS Keychain in the app, memory in tests).
abstract class TvTokenStore {
  Future<String?> read(String tvId);
  Future<void> write(String tvId, String token);
  Future<void> delete(String tvId);
}

class MemoryTokenStore implements TvTokenStore {
  final map = <String, String>{};
  @override
  Future<String?> read(String tvId) async => map[tvId];
  @override
  Future<void> write(String tvId, String token) async => map[tvId] = token;
  @override
  Future<void> delete(String tvId) async => map.remove(tvId);
}

class TvSession {
  TvSession(this.link,
      {required this.deviceId, required this.deviceName, required this.tokens}) {
    _sub = link.messages.listen(_onMessage);
  }

  final TvLink link;
  final String deviceId;
  final String deviceName;
  final TvTokenStore tokens;
  late final StreamSubscription _sub;

  String? tvId;
  String? tvName;
  String? _nonce;
  bool pairedBefore = false;
  bool authed = false;
  bool tvLoggedIn = true;
  TvState? state;

  final _states = StreamController<TvState>.broadcast();
  final _errors = StreamController<TvProtocolException>.broadcast();
  final _waiters = <(Set<String>, Completer<Map<String, dynamic>>)>[];

  Stream<TvState> get states => _states.stream;
  Stream<TvProtocolException> get errors => _errors.stream;
  Future<void> get done => link.done;

  void _onMessage(Map<String, dynamic> m) {
    final t = m['t'];
    if (t == 'state' && m['s'] is Map) {
      state = TvState.fromJson((m['s'] as Map).cast<String, dynamic>(),
          at: DateTime.now());
      _states.add(state!);
    } else if (t == 'error') {
      _errors.add(TvProtocolException('${m['code']}'));
    } else if (t == 'unpaired') {
      authed = false;
      if (tvId != null) tokens.delete(tvId!);
    }
    for (final w in List.of(_waiters)) {
      if (w.$1.contains(t) && !w.$2.isCompleted) {
        _waiters.remove(w);
        w.$2.complete(m);
      }
    }
  }

  Future<Map<String, dynamic>> _ask(Map<String, dynamic> msg, Set<String> replies,
      {Duration timeout = const Duration(seconds: 6)}) {
    final c = Completer<Map<String, dynamic>>();
    final w = (replies, c);
    _waiters.add(w);
    link.send(msg);
    return c.future.timeout(timeout, onTimeout: () {
      _waiters.remove(w);
      throw const TvProtocolException('timeout');
    });
  }

  /// Greets the TV app; true when it already knows this phone.
  Future<bool> hello() async {
    final w = await _ask({'t': 'hello', 'deviceId': deviceId, 'name': deviceName},
        {'welcome'});
    tvId = w['tvId'] as String?;
    tvName = w['tvName'] as String?;
    _nonce = w['nonce'] as String?;
    pairedBefore = w['paired'] == true;
    tvLoggedIn = w['loggedIn'] != false;
    return pairedBefore;
  }

  /// Proves the stored token (never sends it). False when not paired yet.
  Future<bool> authenticate() async {
    final id = tvId, nonce = _nonce;
    if (id == null || nonce == null) return false;
    final token = await tokens.read(id);
    if (token == null) return false;
    final r = await _ask({'t': 'auth', 'deviceId': deviceId, 'mac': tvMac(token, nonce, deviceId)},
        {'authOk', 'authFail'});
    if (r['t'] == 'authFail') {
      _nonce = r['nonce'] as String?;
      await tokens.delete(id); // TV forgot us
      return authed = false;
    }
    return authed = true;
  }

  /// Asks the TV to show a pairing code on screen.
  Future<void> requestCode() async {
    final r = await _ask({'t': 'pairRequest', 'deviceId': deviceId, 'name': deviceName},
        {'pairCode', 'pairFail', 'error'});
    if (r['t'] != 'pairCode') throw TvProtocolException('${r['reason'] ?? r['code']}');
  }

  /// Sends the code read from the TV; stores the token and authenticates.
  Future<void> confirmCode(String code) async {
    final r = await _ask({'t': 'pairConfirm', 'deviceId': deviceId, 'code': code},
        {'paired', 'pairFail'});
    if (r['t'] == 'pairFail') {
      throw TvProtocolException('${r['reason']}', (r['attemptsLeft'] as num?)?.toInt());
    }
    tvId = r['tvId'] as String? ?? tvId;
    tvName = r['tvName'] as String? ?? tvName;
    _nonce = r['nonce'] as String? ?? _nonce;
    await tokens.write(tvId!, r['token'] as String);
    if (!await authenticate()) throw const TvProtocolException('auth_failed');
  }

  void command(String action, [Map<String, dynamic> args = const {}]) {
    if (!authed) return;
    link.send({'t': 'cmd', 'a': action, ...args});
  }

  /// Starts an episode on the TV; completes when the TV reports it (or fails).
  Future<void> play(String dramaId, String episodeId, {int positionMs = 0}) async {
    if (!authed) throw const TvProtocolException('unauthorized');
    final started = states
        .firstWhere((s) => s.episodeId == episodeId && s.screen == 'player')
        .then<Object?>((_) => null)
        .catchError((_) => const TvProtocolException('closed'));
    final failed = errors.first
        .then<Object?>((e) => e)
        .catchError((_) => const TvProtocolException('closed'));
    command('play', {'dramaId': dramaId, 'episodeId': episodeId, 'positionMs': positionMs});
    final r = await Future.any<Object?>([started, failed])
        .timeout(const Duration(seconds: 15),
            onTimeout: () => const TvProtocolException('timeout'));
    if (r is TvProtocolException) throw r;
  }

  Future<void> close() async {
    await _sub.cancel();
    await link.close();
    await _states.close();
    await _errors.close();
  }
}
