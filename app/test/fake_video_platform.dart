import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/widgets.dart';
import 'package:video_player_platform_interface/video_player_platform_interface.dart';

/// In-memory video backend for widget tests. Position advances with the
/// (fake) test clock at the current playback speed while playing, so seeking,
/// speed ramps and end-of-episode behaviour can be checked deterministically.
class FakeVideoPlatform extends VideoPlayerPlatform {
  FakeVideoPlatform({this.duration = const Duration(minutes: 4, seconds: 36)});

  final Duration duration;
  final speeds = <double>[];
  final seeks = <Duration>[];
  final log = <String>[];
  bool playing = false;
  double rate = 1.0;
  Duration _anchorPos = Duration.zero;
  DateTime _anchorAt = clock.now();
  int _next = 0;

  Duration get position {
    var p = _anchorPos;
    if (playing) {
      final us = clock.now().difference(_anchorAt).inMicroseconds * rate;
      p += Duration(microseconds: us.round());
    }
    if (p > duration) p = duration;
    return p;
  }

  void _reanchor() {
    _anchorPos = position;
    _anchorAt = clock.now();
  }

  /// Test helper: jump the media position (as if the user had watched there).
  void setPosition(Duration p) {
    _anchorPos = p;
    _anchorAt = clock.now();
  }

  @override
  Future<void> init() async {}

  @override
  Future<int?> create(DataSource dataSource) async => _next++;

  @override
  Future<int?> createWithOptions(VideoCreationOptions options) async => _next++;

  @override
  Stream<VideoEvent> videoEventsFor(int playerId) {
    late final StreamController<VideoEvent> c;
    c = StreamController<VideoEvent>(onListen: () {
      c.add(VideoEvent(
        eventType: VideoEventType.initialized,
        duration: duration,
        size: const Size(720, 1280),
      ));
    });
    return c.stream;
  }

  @override
  Future<void> dispose(int playerId) async {}

  @override
  Future<void> setLooping(int playerId, bool looping) async {}

  @override
  Future<void> play(int playerId) async {
    _reanchor();
    playing = true;
    log.add('play');
  }

  @override
  Future<void> pause(int playerId) async {
    _reanchor();
    playing = false;
    log.add('pause');
  }

  @override
  Future<void> setVolume(int playerId, double volume) async {}

  @override
  Future<void> seekTo(int playerId, Duration position) async {
    seeks.add(position);
    setPosition(position);
  }

  @override
  Future<void> setPlaybackSpeed(int playerId, double speed) async {
    _reanchor();
    rate = speed;
    speeds.add(speed);
  }

  @override
  Future<Duration> getPosition(int playerId) async => position;

  @override
  Widget buildView(int playerId) => const SizedBox.expand();

  @override
  Widget buildViewWithOptions(VideoViewOptions options) =>
      const SizedBox.expand();

  @override
  Future<void> setMixWithOthers(bool mixWithOthers) async {}
}
