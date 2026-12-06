// Phone <-> Samsung TV remote protocol (mirrors apps/tizen-tv/src/remote.ts).
// Pure Dart: no Flutter imports, so it also runs from a CLI in tests.
import 'dart:convert';

import 'package:crypto/crypto.dart';

/// Samsung Multiscreen (MSF / Smart View) channel the TV app joins.
const kTvChannel = 'com.eclipsemuhendislik.drama.remote';
const kTvEvent = 'ed';
const kMsfPort = 8001;
const kMsfSecurePort = 8002;

/// Port the phone listens on for the reverse transport (TV dials the phone).
const kPhonePort = 47811;
const kPhoneProbePath = '/eclipse-drama-remote';

/// Proof of the pairing token without sending it: HMAC-SHA256(token, nonce:deviceId).
String tvMac(String token, String nonce, String deviceId) =>
    Hmac(sha256, utf8.encode(token))
        .convert(utf8.encode('$nonce:$deviceId'))
        .toString();

/// What the TV reports back (current episode, position, playback state).
class TvState {
  const TvState({
    this.screen = 'idle',
    this.dramaId,
    this.dramaTitle,
    this.episodeId,
    this.episodeNumber,
    this.episodeTitle,
    this.positionMs = 0,
    this.durationMs = 0,
    this.playing = false,
    this.rate = 1,
    this.requestedRate = 1,
    this.volume,
    this.muted = false,
    this.volumeMode = 'video',
    this.receivedAt,
  });

  factory TvState.fromJson(Map<String, dynamic> j, {DateTime? at}) => TvState(
        screen: j['screen'] as String? ?? 'idle',
        dramaId: j['dramaId'] as String?,
        dramaTitle: j['dramaTitle'] as String?,
        episodeId: j['episodeId'] as String?,
        episodeNumber: (j['episodeNumber'] as num?)?.toInt(),
        episodeTitle: j['episodeTitle'] as String?,
        positionMs: (j['positionMs'] as num?)?.toInt() ?? 0,
        durationMs: (j['durationMs'] as num?)?.toInt() ?? 0,
        playing: j['playing'] == true,
        rate: (j['rate'] as num?)?.toDouble() ?? 1,
        requestedRate: (j['requestedRate'] as num?)?.toDouble() ?? 1,
        volume: (j['volume'] as num?)?.toInt(),
        muted: j['muted'] == true,
        volumeMode: j['volumeMode'] as String? ?? 'video',
        receivedAt: at,
      );

  final String screen; // login | idle | player
  final String? dramaId;
  final String? dramaTitle;
  final String? episodeId;
  final int? episodeNumber;
  final String? episodeTitle;
  final int positionMs;
  final int durationMs;
  final bool playing;
  final double rate;
  final double requestedRate;
  final int? volume;
  final bool muted;
  final String volumeMode; // tv (system volume) | video (player volume)
  final DateTime? receivedAt;

  bool get hasEpisode => screen == 'player' && episodeId != null;

  /// True when the TV engine did not apply the requested speed.
  bool get rateIgnored => (rate - requestedRate).abs() > 0.01;

  /// Position extrapolated to [now] while playing (state arrives ~1/s).
  int positionAt(DateTime now) {
    if (!playing || receivedAt == null) return positionMs;
    final p = positionMs + (now.difference(receivedAt!).inMilliseconds * rate).round();
    return durationMs > 0 && p > durationMs ? durationMs : p;
  }
}

class TvProtocolException implements Exception {
  const TvProtocolException(this.code, [this.attemptsLeft]);
  final String code;
  final int? attemptsLeft;
  @override
  String toString() => 'TvProtocolException($code)';
}
