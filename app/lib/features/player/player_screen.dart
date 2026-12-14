import 'dart:async';
import 'dart:convert';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:video_player/video_player.dart';

import '../../app/app_runtime.dart';
import '../../core/api/models.dart';
import '../../core/carplay/carplay_bridge.dart';
import '../../core/i18n/app_strings.dart';
import '../../theme/eclipse_theme.dart';
import '../tv/tv_remote.dart';
import '../tv/tv_screen.dart';
import 'hold_seek.dart';
import 'seek_bar.dart';

/// Full-screen vertical episode feed: swipe up/down to change episode,
/// auto-advances when an episode ends, preloads the next episode, and
/// saves/resumes the playback position.
class PlayerScreen extends StatefulWidget {
  const PlayerScreen({
    required this.dramaId,
    required this.episodeId,
    this.dramaTitle = '',
    this.episodeTitle = 'Episode 1',
    this.episodes = const [],
    this.enableNativeVideo = true,
    super.key,
  });

  final String dramaId;
  final String episodeId;
  final String dramaTitle;
  final String episodeTitle;
  final List<DramaEpisode> episodes;
  final bool enableNativeVideo;

  @override
  State<PlayerScreen> createState() => _PlayerScreenState();
}

/// Per-episode playback state (authorization + video controller).
class _EpisodeSession extends ChangeNotifier {
  _EpisodeSession(this.episode);

  final DramaEpisode episode;
  PlayAuthorization? authorization;
  VideoPlayerController? controller;
  Object? error;
  bool busy = false;
  bool videoFailed = false;
  bool ended = false;
  bool resumed = false;
  bool disposed = false;

  void update() {
    if (!disposed) notifyListeners();
  }

  @override
  void dispose() {
    disposed = true;
    controller?.dispose();
    controller = null;
    super.dispose();
  }
}

/// One press-and-hold seek in progress (see hold_seek.dart for the curve).
class _Hold {
  _Hold({
    required this.forward,
    required this.controller,
    required this.wasPlaying,
    required this.baseSpeed,
    required this.startPos,
  }) : target = startPos;

  final bool forward;
  final VideoPlayerController controller;
  final bool wasPlaying;
  final double baseSpeed;
  final Duration startPos;
  final Stopwatch watch = clock.stopwatch()..start();
  Timer? timer;
  double rate = kHoldMinRate;
  double appliedRate = 0;
  Duration target;
  bool seeking = false;
  bool clamped = false;

  double get seconds => watch.elapsedMicroseconds / 1e6;

  /// Rewind target for the current hold time, clamped to the episode start.
  Duration rewindTarget() {
    final back = Duration(microseconds: (holdDistance(seconds) * 1e6).round());
    final t = startPos - back;
    return t < Duration.zero ? Duration.zero : t;
  }
}

class _PlayerScreenState extends State<PlayerScreen>
    with WidgetsBindingObserver {
  late final PageController pageController;
  late final List<DramaEpisode> feed;
  final sessions = <String, _EpisodeSession>{};
  int index = 0;
  bool overlayVisible = true;
  Timer? overlayTimer;
  double speed = 1.0;
  // Press-and-hold: right half fast-forwards, left half rewinds, same curve.
  _Hold? hold;
  // True while a finger is on the progress bar (it must not start a hold).
  bool barPointerDown = false;
  AppRuntime? _runtime;
  // A forward hold stops this far before the end so it never auto-advances.
  static const holdEndGuard = Duration(milliseconds: 600);
  bool subsOn = true;
  static const speeds = [1.0, 1.25, 1.5, 2.0];
  Timer? progressTimer;
  bool initialized = false;
  StreamSubscription<CarPlayEvent>? _carPlay;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final ready = widget.episodes.where((e) => e.ready).toList();
    feed = ready.isEmpty
        ? [
            DramaEpisode(
              episodeId: widget.episodeId,
              episodeNumber: 1,
              title: widget.episodeTitle,
            ),
          ]
        : ready;
    final start = feed.indexWhere((e) => e.episodeId == widget.episodeId);
    index = start < 0 ? 0 : start;
    pageController = PageController(initialPage: index);
    progressTimer =
        Timer.periodic(const Duration(seconds: 5), (_) => _saveProgress());
    // Playback started on the car screen: stop here so only one plays.
    _carPlay = CarPlayBridge.instance.events.listen((event) {
      if (event != CarPlayEvent.playbackStarted || !mounted) return;
      _holdEnd();
      sessions[feed[index].episodeId]?.controller?.pause();
      _saveProgress();
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // Kept so the last position can still be saved from dispose().
    _runtime = AppRuntimeScope.maybeOf(context);
    if (!initialized) {
      initialized = true;
      _activate(index);
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) {
      _holdEnd();
      sessions[feed[index].episodeId]?.controller?.pause();
      _saveProgress();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    progressTimer?.cancel();
    _carPlay?.cancel();
    overlayTimer?.cancel();
    hold?.timer?.cancel();
    hold = null;
    _saveProgress();
    for (final s in sessions.values) {
      s.dispose();
    }
    sessions.clear();
    pageController.dispose();
    super.dispose();
  }

  _EpisodeSession _sessionFor(int i) => sessions.putIfAbsent(
        feed[i].episodeId,
        () => _EpisodeSession(feed[i]),
      );

  void _saveProgress() {
    final controller = sessions[feed[index].episodeId]?.controller;
    if (controller == null || !controller.value.isInitialized) return;
    _runtime?.saveProgress(
      dramaId: widget.dramaId,
      episodeId: feed[index].episodeId,
      positionMs: controller.value.position.inMilliseconds,
    );
  }

  /// Makes page [i] active: prepares/plays it and preloads the next one.
  void _activate(int i) {
    index = i;
    _showOverlay();
    _prepare(_sessionFor(i));
    if (i + 1 < feed.length) _prepare(_sessionFor(i + 1)); // preload
    // Free memory: keep only previous, current and next controllers.
    for (final entry in sessions.entries.toList()) {
      final pos = feed.indexWhere((e) => e.episodeId == entry.key);
      if ((pos - i).abs() > 1 && entry.value.controller != null) {
        entry.value.controller?.dispose();
        entry.value.controller = null;
        entry.value.authorization = null;
        entry.value.ended = false;
        entry.value.update();
      }
    }
    _syncPlayback();
    if (mounted) setState(() {});
  }

  void _syncPlayback() {
    for (final entry in sessions.entries) {
      final c = entry.value.controller;
      if (c == null || !c.value.isInitialized) continue;
      final active = entry.key == feed[index].episodeId;
      if (active && hold != null) continue; // the hold owns the active player
      if (active && !c.value.isPlaying && !entry.value.ended) {
        c.setPlaybackSpeed(speed);
        c.play();
      } else if (!active && c.value.isPlaying) {
        c.pause();
      }
    }
  }

  Future<void> _prepare(_EpisodeSession s) async {
    if (s.busy || (s.authorization != null && s.controller != null)) return;
    s.busy = true;
    s.error = null;
    s.videoFailed = false;
    s.update();
    final runtime = AppRuntimeScope.of(context);
    try {
      var auth = await runtime.authorizePlayback(
        dramaId: widget.dramaId,
        episodeId: s.episode.episodeId,
      );
      if (playbackTokenNeedsRefresh(auth)) {
        auth = await runtime.authorizePlayback(
          dramaId: widget.dramaId,
          episodeId: s.episode.episodeId,
        );
        if (playbackTokenNeedsRefresh(auth)) {
          throw const AppApiException(
            code: 'APP_PLAYBACK_TOKEN_FAILED',
            message: 'Playback token expired after refresh.',
          );
        }
      }
      if (s.disposed || !mounted) return;
      s.authorization = auth;
      if (widget.enableNativeVideo) await _initController(s, auth, runtime);
      if (s.episode.episodeId == feed[index].episodeId) {
        runtime.recordPlayback(
          dramaId: widget.dramaId,
          dramaTitle: widget.dramaTitle,
          episodeId: s.episode.episodeId,
          episodeTitle: s.episode.title,
        );
      }
    } catch (e) {
      s.error = e;
    } finally {
      s.busy = false;
      s.update();
    }
    if (mounted) _syncPlayback();
  }

  Future<void> _initController(
    _EpisodeSession s,
    PlayAuthorization auth,
    AppRuntime runtime,
  ) async {
    final uri = Uri.tryParse(runtime.url(auth.playerUrl));
    if (uri == null || !uri.hasScheme) {
      s.videoFailed = true;
      return;
    }
    final cache = runtime.videoCache;
    final cacheKey = '${widget.dramaId}_${s.episode.episodeId}';
    final cached = (cache == null || auth.kind == 'hls')
        ? null
        : await cache.lookup(cacheKey);
    final controller = cached != null
        ? VideoPlayerController.file(cached)
        : VideoPlayerController.networkUrl(
            uri,
            formatHint: auth.kind == 'hls' ? VideoFormat.hls : null,
          );
    if (cached == null && cache != null && auth.kind != 'hls') {
      // Fill the bounded disk cache in the background; next play is local.
      unawaited(cache.prefetch(cacheKey, uri));
    }
    s.controller = controller;
    try {
      await controller.initialize();
      await controller.setLooping(false);
      await _loadSubtitles(s, controller, runtime);
      final resume = runtime.resumePointFor(widget.dramaId);
      if (!s.resumed &&
          resume != null &&
          resume.episodeId == s.episode.episodeId &&
          resume.positionMs > 1500 &&
          resume.positionMs < controller.value.duration.inMilliseconds - 3000) {
        s.resumed = true;
        await controller.seekTo(Duration(milliseconds: resume.positionMs));
      }
      controller.addListener(() => _onTick(s));
    } catch (_) {
      s.videoFailed = true;
      s.controller = null;
      await controller.dispose();
    }
  }

  Future<void> _loadSubtitles(
    _EpisodeSession s,
    VideoPlayerController controller,
    AppRuntime runtime,
  ) async {
    if (s.episode.subtitles.isEmpty) return;
    try {
      final res = await http
          .get(Uri.parse(runtime.url(s.episode.subtitles.first.url)))
          .timeout(const Duration(seconds: 15));
      if (res.statusCode == 200) {
        await controller.setClosedCaptionFile(
          Future.value(WebVTTCaptionFile(
              utf8.decode(res.bodyBytes, allowMalformed: true))),
        );
      }
    } catch (_) {
      // Subtitles are optional; playback continues without them.
    }
  }

  void _onTick(_EpisodeSession s) {
    final c = s.controller;
    if (!mounted || s.disposed || c == null || s.ended) return;
    if (hold?.controller == c) return; // a hold clamps at the end itself
    final v = c.value;
    if (!v.isInitialized || v.duration == Duration.zero) return;
    final finished =
        v.position >= v.duration - const Duration(milliseconds: 250);
    if (finished && s.episode.episodeId == feed[index].episodeId) {
      s.ended = true;
      _saveProgress();
      _goNext();
    }
  }

  void _goNext() {
    if (index + 1 < feed.length) {
      pageController.nextPage(
        duration: const Duration(milliseconds: 350),
        curve: Curves.easeOutCubic,
      );
    }
  }

  void _jumpTo(int i) => pageController.animateToPage(
        i,
        duration: const Duration(milliseconds: 350),
        curve: Curves.easeOutCubic,
      );

  Future<void> _showEpisodeList(AppStrings strings) {
    return showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (sheet) => SafeArea(
        child: ListView.builder(
          shrinkWrap: true,
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 18),
          itemCount: feed.length,
          itemBuilder: (context, i) {
            final selected = i == index;
            return ListTile(
              leading: Icon(
                selected
                    ? Icons.play_circle_fill_rounded
                    : Icons.play_circle_outline,
                color: EclipseColors.primary,
              ),
              title: Text(feed[i].title),
              trailing: selected ? const Icon(Icons.check_rounded) : null,
              onTap: () {
                Navigator.of(sheet).pop();
                if (!selected) _jumpTo(i);
              },
            );
          },
        ),
      ),
    );
  }

  /// Shows the title overlay and hides it again (slide down) after 5 seconds.
  void _showOverlay() {
    overlayTimer?.cancel();
    if (!overlayVisible && mounted) setState(() => overlayVisible = true);
    overlayTimer = Timer(const Duration(seconds: 5), () {
      if (mounted) setState(() => overlayVisible = false);
    });
  }

  /// Starts a press-and-hold seek on the active episode.
  ///
  /// Forward plays at the ramping rate. iOS (AVPlayer via video_player) cannot
  /// play backwards at a variable rate — negative speeds are rejected — so
  /// rewind pauses and issues controlled seeks to `start - ∫rate dt`, which
  /// moves back through the episode at exactly the same speed curve.
  void _holdStart({required bool forward}) {
    final c = sessions[feed[index].episodeId]?.controller;
    if (hold != null || c == null || !c.value.isInitialized) return;
    final h = _Hold(
      forward: forward,
      controller: c,
      wasPlaying: c.value.isPlaying,
      baseSpeed: speed,
      startPos: c.value.position,
    );
    hold = h;
    if (forward) {
      h.appliedRate = kHoldMinRate;
      c.setPlaybackSpeed(kHoldMinRate);
      if (!c.value.isPlaying) c.play();
    } else if (c.value.isPlaying) {
      c.pause();
    }
    h.timer = Timer.periodic(
        const Duration(milliseconds: 25), (_) => _holdTick(h));
    setState(() {});
  }

  void _holdTick(_Hold h) {
    if (!mounted || hold != h) return;
    final c = h.controller;
    h.rate = holdRate(h.seconds);
    if (h.forward) {
      final endGuard = c.value.duration - holdEndGuard;
      if (!h.clamped && c.value.position >= endGuard) {
        h.clamped = true; // stop at the end of the episode
        c.pause();
        c.seekTo(endGuard);
      } else if (!h.clamped && (h.rate - h.appliedRate).abs() >= 0.005) {
        h.appliedRate = h.rate;
        c.setPlaybackSpeed(h.rate);
      }
    } else {
      h.target = h.rewindTarget();
      // One seek in flight at a time; each new seek aims at where the curve
      // says we should be now, so slow seeks never make rewind fall behind.
      if (!h.seeking && !h.clamped) {
        h.seeking = true;
        if (h.target == Duration.zero) h.clamped = true;
        c.seekTo(h.target).whenComplete(() => h.seeking = false);
      }
    }
    setState(() {});
  }

  /// Ends the hold: stops seeking at the position reached and restores the
  /// previous playback speed and playing / paused state.
  Future<void> _holdEnd() async {
    final h = hold;
    if (h == null) return;
    h.timer?.cancel();
    hold = null;
    final c = h.controller;
    try {
      if (!h.forward) await c.seekTo(h.rewindTarget());
      await c.setPlaybackSpeed(h.baseSpeed);
      if (h.wasPlaying && !c.value.isPlaying) await c.play();
      if (!h.wasPlaying && c.value.isPlaying) await c.pause();
    } catch (_) {
      // Controller was disposed meanwhile (episode changed); nothing to restore.
    }
    if (mounted) setState(() {});
  }

  /// Hands the current episode (at the current position) to the TV app and
  /// pauses it here; the TV streams it itself.
  Future<void> _playOnTv() async {
    final c = sessions[feed[index].episodeId]?.controller;
    final pos = c != null && c.value.isInitialized ? c.value.position.inMilliseconds : 0;
    await _holdEnd();
    await c?.pause();
    _saveProgress();
    if (!mounted) return;
    await openTvScreen(context,
        request: TvPlayRequest(
            dramaId: widget.dramaId,
            episodeId: feed[index].episodeId,
            positionMs: pos));
  }

  /// Jumps [by] within the current episode (never past its end), keeping the
  /// playing / paused state.
  Future<void> _skip(Duration by) async {
    final c = sessions[feed[index].episodeId]?.controller;
    if (c == null || !c.value.isInitialized) return;
    final total = c.value.duration;
    final endGuard = total - const Duration(milliseconds: 500);
    var target = c.value.position + by;
    if (target > endGuard) target = endGuard;
    if (target < Duration.zero) target = Duration.zero;
    _showOverlay();
    await c.seekTo(target);
  }

  void _cycleSpeed() {
    final next = speeds[(speeds.indexOf(speed) + 1) % speeds.length];
    setState(() => speed = next);
    sessions[feed[index].episodeId]?.controller?.setPlaybackSpeed(next);
  }

  @override
  Widget build(BuildContext context) {
    final runtime = AppRuntimeScope.of(context);
    final strings = runtime.strings;
    final isFavorite = runtime.isFavorite(widget.dramaId);
    final title = '${widget.dramaTitle} · ${feed[index].title}';
    return Scaffold(
      backgroundColor: Colors.black,
      body: Stack(
        children: [
          Positioned.fill(
            child: GestureDetector(
              behavior: HitTestBehavior.translucent,
              onLongPressStart: (d) {
                if (barPointerDown) return; // the progress bar has this touch
                _holdStart(
                    forward: d.localPosition.dx >
                        MediaQuery.of(context).size.width / 2);
              },
              onLongPressEnd: (_) => _holdEnd(),
              onLongPressCancel: _holdEnd,
              child: PageView.builder(
                controller: pageController,
                scrollDirection: Axis.vertical,
                itemCount: feed.length,
                onPageChanged: (i) {
                  _saveProgress();
                  _activate(i);
                },
                itemBuilder: (context, i) {
                  final session = _sessionFor(i);
                  return _EpisodePage(
                    key: ValueKey(session.episode.episodeId),
                    session: session,
                    strings: strings,
                    enableNativeVideo: widget.enableNativeVideo,
                    subsOn: subsOn,
                    onTap: _showOverlay,
                    onBarPointer: (down) => barPointerDown = down,
                    onRetry: () {
                      session.error = null;
                      _prepare(session);
                    },
                  );
                },
              ),
            ),
          ),
          if (hold != null)
            Positioned(
              top: 0,
              left: 0,
              right: 0,
              child: SafeArea(
                child: Center(
                  child: IgnorePointer(
                    child: Container(
                      margin: const EdgeInsets.only(top: 12),
                      padding: const EdgeInsets.symmetric(
                          horizontal: 14, vertical: 6),
                      decoration: BoxDecoration(
                          color: Colors.black54,
                          borderRadius: BorderRadius.circular(18)),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            '${hold!.forward ? '▶▶' : '◀◀'} '
                            '${formatHoldRate(hold!.rate)}',
                            key: const Key('player-hold-rate'),
                            style: const TextStyle(
                                color: Colors.white,
                                fontWeight: FontWeight.w800),
                          ),
                          Text(
                            formatClock(hold!.forward
                                ? hold!.controller.value.position
                                : hold!.target),
                            key: const Key('player-hold-time'),
                            style: const TextStyle(
                                color: Colors.white70,
                                fontSize: 12,
                                fontFeatures: [FontFeature.tabularFigures()]),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
          SafeArea(
            child: Stack(
              children: [
                Positioned(
                  top: 4,
                  left: 4,
                  child: IconButton(
                    onPressed: () => Navigator.of(context).pop(),
                    icon: const Icon(Icons.arrow_back, color: Colors.white),
                  ),
                ),
                Positioned(
                  top: 4,
                  right: 4,
                  child: IconButton(
                    key: const Key('player-cast'),
                    tooltip: strings.playOnTv,
                    onPressed: _playOnTv,
                    icon: const Icon(Icons.cast_rounded, color: Colors.white),
                  ),
                ),
                Positioned(
                  right: 12,
                  bottom: 96,
                  child: Column(
                    children: [
                      _ActionButton(
                        tooltip: strings.favorites,
                        onPressed: () => runtime.toggleFavorite(
                          CatalogDrama(
                            dramaId: widget.dramaId,
                            title: widget.dramaTitle,
                          ),
                        ),
                        icon: Icon(
                          isFavorite ? Icons.favorite : Icons.favorite_border,
                          color:
                              isFavorite ? EclipseColors.primary : Colors.white,
                        ),
                        label: strings.favorites,
                      ),
                      const SizedBox(height: 16),
                      if (feed[index].subtitles.isNotEmpty) ...[
                        _ActionButton(
                          tooltip: strings.subtitles,
                          onPressed: () => setState(() => subsOn = !subsOn),
                          icon: Icon(
                            subsOn
                                ? Icons.closed_caption
                                : Icons.closed_caption_off,
                            color: Colors.white,
                          ),
                          label: strings.subtitles,
                        ),
                        const SizedBox(height: 16),
                      ],
                      _ActionButton(
                        key: const Key('player-skip-forward'),
                        tooltip: strings.skipForward10,
                        onPressed: () => _skip(const Duration(seconds: 10)),
                        icon: const Icon(Icons.forward_10_rounded),
                        label: strings.skipForward10Short,
                      ),
                      const SizedBox(height: 16),
                      _ActionButton(
                        tooltip: strings.playbackSpeed,
                        onPressed: _cycleSpeed,
                        icon: const Icon(Icons.speed_rounded),
                        label:
                            '${speed == speed.roundToDouble() ? speed.toInt() : speed}x',
                      ),
                      const SizedBox(height: 16),
                      _ActionButton(
                        tooltip: strings.episodeList,
                        onPressed: () => _showEpisodeList(strings),
                        icon: const Icon(Icons.list_alt),
                        label: '${index + 1}/${feed.length}',
                      ),
                    ],
                  ),
                ),
                Positioned(
                  left: 16,
                  right: 84,
                  bottom: 28,
                  child: IgnorePointer(
                    child: AnimatedSlide(
                      offset:
                          overlayVisible ? Offset.zero : const Offset(0, 1.5),
                      duration: const Duration(milliseconds: 350),
                      curve: Curves.easeInOut,
                      child: AnimatedOpacity(
                        opacity: overlayVisible ? 1 : 0,
                        duration: const Duration(milliseconds: 350),
                        child: Text(
                          title,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 17,
                            fontWeight: FontWeight.w800,
                            shadows: [Shadow(blurRadius: 6)],
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _EpisodePage extends StatelessWidget {
  const _EpisodePage({
    required this.session,
    required this.strings,
    required this.enableNativeVideo,
    required this.onRetry,
    required this.onTap,
    this.onBarPointer,
    this.subsOn = true,
    super.key,
  });

  final ValueChanged<bool>? onBarPointer;
  final bool subsOn;
  final _EpisodeSession session;
  final AppStrings strings;
  final bool enableNativeVideo;
  final VoidCallback onRetry;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: session,
      builder: (context, _) {
        final controller = session.controller;
        final ready = controller != null && controller.value.isInitialized;
        final bottomInset = MediaQuery.of(context).padding.bottom;
        return Stack(
          fit: StackFit.expand,
          children: [
            const ColoredBox(color: Colors.black),
            if (ready)
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () {
                  onTap();
                  controller.value.isPlaying
                      ? controller.pause()
                      : controller.play();
                },
                // Vertical videos fill the screen; landscape ones are shown whole.
                child: FittedBox(
                  fit: controller.value.size.width /
                              controller.value.size.height <
                          0.75
                      ? BoxFit.cover
                      : BoxFit.contain,
                  clipBehavior: Clip.hardEdge,
                  child: SizedBox(
                    width: controller.value.size.width,
                    height: controller.value.size.height,
                    child: VideoPlayer(controller),
                  ),
                ),
              ),
            if (ready)
              ValueListenableBuilder<VideoPlayerValue>(
                valueListenable: controller,
                builder: (context, value, _) => IgnorePointer(
                  child: AnimatedOpacity(
                    opacity: value.isPlaying ? 0 : 1,
                    duration: const Duration(milliseconds: 150),
                    child: const Center(
                      child: Icon(Icons.play_arrow_rounded,
                          size: 84, color: Colors.white70),
                    ),
                  ),
                ),
              ),
            if (ready && subsOn && session.episode.subtitles.isNotEmpty)
              Positioned(
                left: 12,
                right: 12,
                bottom: 64 + bottomInset,
                child: IgnorePointer(
                  child: ValueListenableBuilder<VideoPlayerValue>(
                    valueListenable: controller,
                    builder: (context, value, _) => value.caption.text.isEmpty
                        ? const SizedBox.shrink()
                        : Center(
                            child: Container(
                              padding: const EdgeInsets.symmetric(
                                  horizontal: 10, vertical: 4),
                              decoration: BoxDecoration(
                                color: Colors.black54,
                                borderRadius: BorderRadius.circular(6),
                              ),
                              child: Text(
                                value.caption.text,
                                textAlign: TextAlign.center,
                                style: const TextStyle(
                                    color: Colors.white,
                                    fontSize: 17,
                                    height: 1.25),
                              ),
                            ),
                          ),
                  ),
                ),
              ),
            // Above the iPhone home indicator and away from the screen edges:
            // iOS claims horizontal swipes on the bottom edge (app switching)
            // and the left edge (back), which made the bar impossible to drag.
            if (ready)
              Positioned(
                left: 16,
                right: 16,
                bottom: bottomInset + 6,
                child: SeekBar(
                  controller: controller,
                  onPointerActive: onBarPointer,
                ),
              ),
            Center(child: _status()),
          ],
        );
      },
    );
  }

  Widget _status() {
    if (session.busy) {
      return Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const CircularProgressIndicator(color: Colors.white),
          const SizedBox(height: 12),
          Text(strings.preparingVideo,
              style: const TextStyle(
                  color: Colors.white, fontWeight: FontWeight.w800)),
        ],
      );
    }
    if (session.error != null) {
      return _Card(children: [
        Text(
          playbackErrorMessage(strings, session.error),
          textAlign: TextAlign.center,
          style: const TextStyle(color: Colors.white),
        ),
        const SizedBox(height: 14),
        FilledButton(onPressed: onRetry, child: Text(strings.retry)),
      ]);
    }
    if (session.videoFailed ||
        (!enableNativeVideo && session.authorization != null)) {
      return _Card(children: [
        const Icon(Icons.videocam_off_outlined, size: 48, color: Colors.white),
        const SizedBox(height: 8),
        Text(strings.playbackFallback,
            textAlign: TextAlign.center,
            style: const TextStyle(color: Colors.white70)),
        const SizedBox(height: 12),
        FilledButton(onPressed: onRetry, child: Text(strings.retry)),
      ]);
    }
    return const SizedBox.shrink();
  }
}

class _Card extends StatelessWidget {
  const _Card({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.symmetric(horizontal: 32),
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.62),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: Colors.white24),
      ),
      child: Column(mainAxisSize: MainAxisSize.min, children: children),
    );
  }
}

class _ActionButton extends StatelessWidget {
  const _ActionButton({
    required this.tooltip,
    required this.onPressed,
    required this.icon,
    required this.label,
    super.key,
  });

  final String tooltip;
  final VoidCallback? onPressed;
  final Widget icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        IconButton.filled(
          tooltip: tooltip,
          onPressed: onPressed,
          style: IconButton.styleFrom(
            backgroundColor: Colors.black.withValues(alpha: 0.34),
            foregroundColor: Colors.white,
          ),
          icon: icon,
        ),
        const SizedBox(height: 4),
        Text(label,
            style: const TextStyle(
                color: Colors.white,
                fontSize: 11,
                fontWeight: FontWeight.w800)),
      ],
    );
  }
}

String playbackErrorMessage(AppStrings strings, Object? error) {
  if (error is AppApiException) {
    return switch (error.code) {
      'APP_EPISODE_NOT_READY' => strings.episodeNotReady,
      'APP_NOT_FOUND' || 'APP_DRAMA_NOT_AVAILABLE' => strings.notAuthorized,
      'APP_PLAYBACK_TOKEN_FAILED' => strings.playbackTokenFailed,
      _ => strings.serviceMaintenance,
    };
  }
  return strings.serviceMaintenance;
}

bool playbackTokenNeedsRefresh(
  PlayAuthorization authorization, {
  DateTime? now,
  Duration refreshBefore = const Duration(seconds: 30),
}) {
  final expiresAt = DateTime.tryParse(authorization.tokenExpiresAt);
  if (expiresAt == null) return true;
  final threshold = (now ?? DateTime.now().toUtc()).add(refreshBefore);
  return !expiresAt.toUtc().isAfter(threshold);
}
