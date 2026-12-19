import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/widgets.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'core/phone_server.dart';
import 'core/tv_discovery.dart';
import 'core/tv_link.dart';
import 'core/tv_protocol.dart';
import 'core/tv_session.dart';

/// Pairing tokens live in the iOS Keychain.
class KeychainTvTokens implements TvTokenStore {
  const KeychainTvTokens();
  static const _s = FlutterSecureStorage(
      iOptions: IOSOptions(
          accessibility: KeychainAccessibility.first_unlock_this_device));
  @override
  Future<String?> read(String tvId) => _s.read(key: 'tv.token.$tvId');
  @override
  Future<void> write(String tvId, String token) =>
      _s.write(key: 'tv.token.$tvId', value: token);
  @override
  Future<void> delete(String tvId) => _s.delete(key: 'tv.token.$tvId');
}

class SavedTv {
  const SavedTv({required this.tvId, required this.name, required this.ip});
  factory SavedTv.fromJson(Map<String, dynamic> j) =>
      SavedTv(tvId: '${j['tvId']}', name: '${j['name']}', ip: '${j['ip']}');
  final String tvId;
  final String name;
  final String ip;
  Map<String, dynamic> toJson() => {'tvId': tvId, 'name': name, 'ip': ip};
}

class TvPlayRequest {
  const TvPlayRequest(
      {required this.dramaId, required this.episodeId, this.positionMs = 0});
  final String dramaId;
  final String episodeId;
  final int positionMs;
}

enum TvPhase { idle, connecting, needsPairing, codeShown, connected }

/// Phone side of "control the Samsung TV app over the same Wi-Fi".
///
/// The phone only sends control messages; the TV app resolves the episode
/// with its own session and streams it from the Eclipse Stream server, so TV
/// playback continues when the phone locks, disconnects or leaves Wi-Fi.
class TvRemote extends ChangeNotifier with WidgetsBindingObserver {
  TvRemote({TvTokenStore? tokens, this.useServer = true})
      : tokens = tokens ?? const KeychainTvTokens();

  final TvTokenStore tokens;
  final bool useServer;

  TvPhase phase = TvPhase.idle;

  /// Status / error code for the UI (see AppStrings.tvMessage).
  String? message;
  int? attemptsLeft;
  bool scanning = false;
  List<FoundTv> found = [];
  List<SavedTv> saved = [];
  String? selfIp;
  TvSession? session;
  TvPlayRequest? pending;
  PhoneServer? _server;
  String deviceId = '';
  String deviceName = 'iPhone';
  bool _activated = false;
  bool _disposed = false;

  TvState? get state => session?.state;
  bool get connected => phase == TvPhase.connected && session?.authed == true;
  String? get tvName => session?.tvName;
  String? get linkLabel => session?.link.label;

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  Future<void> activate() async {
    if (_activated) {
      if (session == null && saved.isNotEmpty) unawaited(reconnect());
      return;
    }
    _activated = true;
    WidgetsBinding.instance.addObserver(this);
    final prefs = await SharedPreferences.getInstance();
    deviceId = prefs.getString('tv.deviceId') ?? _randomId();
    await prefs.setString('tv.deviceId', deviceId);
    try {
      final list = jsonDecode(prefs.getString('tv.saved') ?? '[]') as List;
      saved = list
          .map((e) => SavedTv.fromJson((e as Map).cast<String, dynamic>()))
          .toList();
    } catch (_) {
      saved = [];
    }
    await _startServer();
    selfIp = await localIPv4();
    _notify();
    if (saved.isNotEmpty) {
      await reconnect();
    }
    if (!connected) unawaited(scan());
  }

  Future<void> _startServer() async {
    if (!useServer || _server != null) return;
    try {
      _server = await PhoneServer.start(name: deviceName);
      _server!.links.listen(_onReverse);
    } catch (_) {
      // Port busy: the reverse transport is unavailable, MSF still works.
    }
  }

  static String _randomId() {
    final r = Random.secure();
    return 'ios-${List.generate(16, (_) => r.nextInt(256).toRadixString(16).padLeft(2, '0')).join()}';
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _activated) {
      _startServer();
      if (session == null && saved.isNotEmpty) reconnect();
    }
  }

  /// Unicast sweep of the phone's /24 for Samsung TVs.
  Future<void> scan() async {
    if (scanning) return;
    scanning = true;
    message = null;
    found = [];
    _notify();
    selfIp = await localIPv4();
    if (selfIp == null) {
      scanning = false;
      message = 'no_wifi';
      _notify();
      return;
    }
    for (final s in saved) {
      final tv = await probeTv(s.ip);
      if (tv != null && !found.any((f) => f.ip == tv.ip)) {
        found = [...found, tv];
        _notify();
      }
    }
    await for (final tv in scanSubnet(selfIp!)) {
      if (!found.any((f) => f.ip == tv.ip)) {
        found = [...found, tv];
        _notify();
      }
    }
    scanning = false;
    if (found.isEmpty && !connected) message = 'no_tv';
    _notify();
  }

  Future<void> reconnect() async {
    if (saved.isEmpty || phase == TvPhase.connecting) return;
    await connectIp(saved.first.ip, quiet: true);
  }

  /// Connects to the Eclipse Stream app on the TV at [ip] (scan result or the
  /// manually entered local IP).
  Future<void> connectIp(String ip, {bool quiet = false}) async {
    ip = ip.trim();
    if (!isValidIPv4(ip)) {
      message = 'bad_ip';
      _notify();
      return;
    }
    await disconnect(keepMessage: true);
    phase = TvPhase.connecting;
    message = null;
    _notify();
    final prefs = await SharedPreferences.getInstance();
    try {
      final link = await MsfLink.connect(ip,
          name: deviceName,
          samsungToken: prefs.getString('tv.samsung.$ip'),
          onSamsungToken: (t) => prefs.setString('tv.samsung.$ip', t));
      await _startSession(link);
    } on TvProtocolException {
      phase = TvPhase.idle;
      if (!quiet) message = 'msf_failed';
      _notify();
    }
  }

  void _onReverse(ReverseLink link) {
    if (connected || phase == TvPhase.codeShown) {
      link.close(); // already talking to a TV
      return;
    }
    _startSession(link);
  }

  Future<void> _startSession(TvLink link) async {
    final old = session;
    if (old != null && old.link != link) await old.close();
    final s = TvSession(link,
        deviceId: deviceId, deviceName: deviceName, tokens: tokens);
    session = s;
    phase = TvPhase.connecting;
    _notify();
    try {
      await s.hello();
    } catch (_) {
      if (session == s) {
        session = null;
        phase = TvPhase.idle;
        message = 'no_answer';
        _notify();
      }
      await s.close();
      return;
    }
    s.states.listen((_) => _notify());
    s.errors.listen((e) {
      message = e.code;
      _notify();
    });
    s.done.then((_) {
      if (session != s) return;
      session = null;
      phase = TvPhase.idle;
      message = 'closed';
      _notify();
    });
    bool ok = false;
    try {
      ok = await s.authenticate();
    } catch (_) {}
    if (session != s) return;
    if (ok) {
      await _connected(s);
    } else {
      phase = TvPhase.needsPairing;
      _notify();
    }
  }

  Future<void> _connected(TvSession s) async {
    phase = TvPhase.connected;
    message = s.tvLoggedIn ? null : 'tv_login';
    final entry = SavedTv(
        tvId: s.tvId ?? s.link.ip, name: s.tvName ?? 'TV', ip: s.link.ip);
    saved = [entry, ...saved.where((x) => x.tvId != entry.tvId)].take(5).toList();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(
        'tv.saved', jsonEncode(saved.map((e) => e.toJson()).toList()));
    _notify();
    final p = pending;
    pending = null;
    if (p != null) await playOnTv(p);
  }

  Future<void> requestCode() async {
    final s = session;
    if (s == null) return;
    try {
      await s.requestCode();
      phase = TvPhase.codeShown;
      message = null;
    } on TvProtocolException catch (e) {
      message = e.code;
    }
    _notify();
  }

  /// Returns null on success, else a message code for the code dialog.
  Future<String?> confirmCode(String code) async {
    final s = session;
    if (s == null) return 'closed';
    try {
      await s.confirmCode(code.replaceAll(RegExp(r'\D'), ''));
      attemptsLeft = null;
      await _connected(s);
      return null;
    } on TvProtocolException catch (e) {
      attemptsLeft = e.attemptsLeft;
      if (e.code != 'code') phase = TvPhase.needsPairing;
      _notify();
      return e.code;
    }
  }

  /// Plays an episode on the TV now, or right after connecting/pairing.
  Future<void> playOnTv(TvPlayRequest r) async {
    final s = session;
    if (!connected || s == null) {
      pending = r;
      _notify();
      return;
    }
    try {
      message = null;
      _notify();
      await s.play(r.dramaId, r.episodeId, positionMs: r.positionMs);
    } on TvProtocolException catch (e) {
      message = e.code;
    }
    _notify();
  }

  void _cmd(String a, [Map<String, dynamic> args = const {}]) =>
      session?.command(a, args);
  void togglePlay() => _cmd('toggle');
  void seekBy(Duration d) => _cmd('seekBy', {'ms': d.inMilliseconds});
  void seekTo(Duration d) => _cmd('seekTo', {'ms': d.inMilliseconds});
  void volume(int dir) => _cmd('volume', {'dir': dir});
  void mute() => _cmd('mute');
  void speed(double rate) => _cmd('speed', {'rate': rate});
  void episode(int dir) => _cmd('episode', {'dir': dir});
  void stop() => _cmd('stop');

  Future<void> disconnect({bool keepMessage = false}) async {
    final s = session;
    session = null;
    phase = TvPhase.idle;
    if (!keepMessage) message = null;
    if (s != null) await s.close();
    _notify();
  }

  Future<void> forget() async {
    final s = session;
    for (final t in saved) {
      await tokens.delete(t.tvId);
    }
    if (s?.tvId != null) await tokens.delete(s!.tvId!);
    saved = [];
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('tv.saved');
    await disconnect();
  }

  @override
  void dispose() {
    _disposed = true;
    if (_activated) WidgetsBinding.instance.removeObserver(this);
    session?.close();
    _server?.close();
    super.dispose();
  }
}
