// Headless phone remote: drives the same phone-side code the iOS app uses
// (MsfLink / PhoneServer / TvSession) from stdin, for end-to-end tests
// against the real Tizen app (apps/tizen-tv/test/e2e-remote.mjs).
//
//   dart run tool/tv_remote_cli.dart --ip 127.0.0.1 [--port 8001] [--tokens f.json] [--device id]
//
// stdin commands: connect | reverse | auth | pair | code <digits> |
//                 play <dramaId> <episodeId> [posMs] | cmd <action> [json] | quit
// stdout: one JSON event per line.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:eclipse_drama/features/tv/core/phone_server.dart';
import 'package:eclipse_drama/features/tv/core/tv_link.dart';
import 'package:eclipse_drama/features/tv/core/tv_protocol.dart';
import 'package:eclipse_drama/features/tv/core/tv_session.dart';

class FileTokens implements TvTokenStore {
  FileTokens(this.path);
  final String path;
  Map<String, dynamic> _all() {
    try {
      return jsonDecode(File(path).readAsStringSync()) as Map<String, dynamic>;
    } catch (_) {
      return {};
    }
  }

  @override
  Future<String?> read(String tvId) async => _all()[tvId] as String?;
  @override
  Future<void> write(String tvId, String token) async =>
      File(path).writeAsStringSync(jsonEncode({..._all(), tvId: token}));
  @override
  Future<void> delete(String tvId) async =>
      File(path).writeAsStringSync(jsonEncode(_all()..remove(tvId)));
}

void out(Map<String, dynamic> m) => stdout.writeln(jsonEncode(m));

Future<void> main(List<String> args) async {
  String arg(String k, String d) {
    final i = args.indexOf(k);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : d;
  }

  final ip = arg('--ip', '127.0.0.1');
  final port = int.parse(arg('--port', '$kMsfPort'));
  final tokens = FileTokens(arg('--tokens', 'tv_tokens.json'));
  final deviceId = arg('--device', 'cli-phone');
  TvSession? s;

  Future<void> start(TvLink link) async {
    s = TvSession(link, deviceId: deviceId, deviceName: 'CLI iPhone', tokens: tokens);
    s!.states.listen((st) => out({
          'ev': 'state', 'screen': st.screen, 'episodeId': st.episodeId,
          'positionMs': st.positionMs, 'durationMs': st.durationMs,
          'playing': st.playing, 'rate': st.rate, 'volume': st.volume,
          'muted': st.muted, 'volumeMode': st.volumeMode,
        }));
    s!.errors.listen((e) => out({'ev': 'error', 'code': e.code}));
    s!.done.then((_) => out({'ev': 'closed'}));
    final paired = await s!.hello();
    out({'ev': 'welcome', 'paired': paired, 'tvName': s!.tvName, 'link': link.label});
  }

  out({'ev': 'ready'});
  await for (final line in stdin.transform(utf8.decoder).transform(const LineSplitter())) {
    final p = line.trim().split(RegExp(r'\s+'));
    try {
      switch (p.first) {
        case 'connect':
          await start(await MsfLink.connect(ip, port: port, trySecure: false, name: 'CLI iPhone'));
        case 'reverse':
          final server = await PhoneServer.start(name: 'CLI iPhone');
          out({'ev': 'listening', 'port': server.port});
          await start(await server.links.first);
        case 'auth':
          out({'ev': 'auth', 'ok': await s!.authenticate()});
        case 'pair':
          await s!.requestCode();
          out({'ev': 'pairCode'});
        case 'code':
          await s!.confirmCode(p[1]);
          out({'ev': 'paired', 'authed': s!.authed});
        case 'play':
          await s!.play(p[1], p[2], positionMs: p.length > 3 ? int.parse(p[3]) : 0);
          out({'ev': 'playing', 'episodeId': p[2]});
        case 'cmd':
          final extra = p.length > 2
              ? (jsonDecode(p.sublist(2).join(' ')) as Map).cast<String, dynamic>()
              : <String, dynamic>{};
          s!.command(p[1], extra);
          out({'ev': 'sent', 'a': p[1]});
        case 'quit':
          await s?.close();
          exit(0);
      }
    } on TvProtocolException catch (e) {
      out({'ev': 'fail', 'cmd': p.first, 'code': e.code, 'attemptsLeft': e.attemptsLeft});
    } catch (e) {
      out({'ev': 'fail', 'cmd': p.first, 'code': '$e'});
    }
  }
}
