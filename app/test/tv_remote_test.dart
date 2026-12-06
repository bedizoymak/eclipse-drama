import 'dart:async';

import 'package:eclipse_drama/features/tv/core/tv_discovery.dart';
import 'package:eclipse_drama/features/tv/core/tv_link.dart';
import 'package:eclipse_drama/features/tv/core/tv_protocol.dart';
import 'package:eclipse_drama/features/tv/core/tv_session.dart';
import 'package:flutter_test/flutter_test.dart';

/// In-memory link with a scripted TV on the other end.
class ScriptedLink implements TvLink {
  ScriptedLink(this.tv);
  final void Function(Map<String, dynamic> msg, void Function(Map<String, dynamic>) reply) tv;
  final sent = <Map<String, dynamic>>[];
  final _in = StreamController<Map<String, dynamic>>.broadcast();
  final _done = Completer<void>();
  @override
  String get label => 'test';
  @override
  String get ip => '192.168.1.50';
  @override
  Stream<Map<String, dynamic>> get messages => _in.stream;
  @override
  void send(Map<String, dynamic> msg) {
    sent.add(msg);
    scheduleMicrotask(() => tv(msg, _in.add));
  }

  @override
  Future<void> close() async {
    if (!_done.isCompleted) _done.complete();
  }

  @override
  Future<void> get done => _done.future;
}

void main() {
  test('MAC matches the TV implementation (HMAC-SHA256 of nonce:deviceId)', () {
    // Same vector computed with node:crypto, which the TV-side tests also check.
    expect(tvMac('tok-123', 'nonce-abc', 'ios-dev'),
        '073c0924395694528151a7376f349f3709c03dc3e3a38725aba9e192dc429db0');
  });

  test('state parsing, extrapolated position, ignored speed', () {
    final at = DateTime(2026, 1, 1, 12);
    final s = TvState.fromJson({
      'screen': 'player', 'episodeId': 'e2', 'positionMs': 10000, 'durationMs': 60000,
      'playing': true, 'rate': 1.0, 'requestedRate': 1.5, 'volume': 30, 'volumeMode': 'tv',
    }, at: at);
    expect(s.hasEpisode, isTrue);
    expect(s.positionAt(at.add(const Duration(seconds: 2))), 12000);
    expect(s.positionAt(at.add(const Duration(minutes: 5))), 60000);
    expect(s.rateIgnored, isTrue, reason: 'TV kept ×1.0 although ×1.5 was asked');
  });

  test('IPv4 validation for the manual fallback', () {
    expect(isValidIPv4('192.168.1.50'), isTrue);
    expect(isValidIPv4(' 10.0.0.7 '), isTrue);
    expect(isValidIPv4('192.168.1.256'), isFalse);
    expect(isValidIPv4('tv.local'), isFalse);
  });

  test('session: pair with code, token kept in the store, then auth by MAC only', () async {
    const token = 'feedbeef';
    String nonce = 'n1';
    final link = ScriptedLink((m, reply) {
      switch (m['t']) {
        case 'hello':
          reply({'t': 'welcome', 'tvId': 'tv1', 'tvName': 'Salon', 'nonce': nonce, 'paired': false});
        case 'pairRequest':
          reply({'t': 'pairCode', 'ttlMs': 120000});
        case 'pairConfirm':
          reply(m['code'] == '123456'
              ? {'t': 'paired', 'token': token, 'tvId': 'tv1', 'tvName': 'Salon', 'nonce': nonce}
              : {'t': 'pairFail', 'reason': 'code', 'attemptsLeft': 4});
        case 'auth':
          final ok = m['mac'] == tvMac(token, nonce, 'dev');
          nonce = 'n2';
          reply(ok ? {'t': 'authOk'} : {'t': 'authFail', 'nonce': nonce});
          if (ok) reply({'t': 'state', 's': {'screen': 'idle'}});
        case 'cmd':
          if (m['a'] == 'play') {
            reply({'t': 'state', 's': {'screen': 'player', 'episodeId': m['episodeId'], 'playing': true}});
          }
      }
    });
    final store = MemoryTokenStore();
    final s = TvSession(link, deviceId: 'dev', deviceName: 'iPhone', tokens: store);
    expect(await s.hello(), isFalse);
    expect(await s.authenticate(), isFalse, reason: 'no token yet');
    await s.requestCode();
    await expectLater(s.confirmCode('000000'),
        throwsA(isA<TvProtocolException>().having((e) => e.attemptsLeft, 'left', 4)));
    await s.confirmCode('123456');
    expect(s.authed, isTrue);
    expect(store.map['tv1'], token);
    final authMsg = link.sent.lastWhere((m) => m['t'] == 'auth');
    expect(authMsg.toString(), isNot(contains(token)), reason: 'token never sent back');
    s.command('toggle');
    expect(link.sent.last, {'t': 'cmd', 'a': 'toggle'});
    await s.play('d1', 'e5', positionMs: 4000);
    expect(link.sent.last, {'t': 'cmd', 'a': 'play', 'dramaId': 'd1', 'episodeId': 'e5', 'positionMs': 4000});
    expect(s.state?.episodeId, 'e5');
    await s.close();
  });
}
