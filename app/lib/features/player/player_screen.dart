import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:video_player/video_player.dart';

import '../../app/app_runtime.dart';
import '../../core/api/models.dart';
import '../../core/i18n/app_strings.dart';
import '../../theme/eclipse_theme.dart';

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

class _PlayerScreenState extends State<PlayerScreen>
    with WidgetsBindingObserver {
  late final PageController pageController;
  late final List<DramaEpisode> feed;
  final sessions = <String, _EpisodeSession>{};
  int index = 0;
  bool overlayVisible = true;
  Timer? overlayTimer;
  double speed = 1.0;
  // Press-and-hold on the right half: 1.25x -> 1.5x -> 1.75x -> 2x, release restores.
  static const boostSteps = [1.25, 1.5, 1.75, 2.0];
  Timer? boostTimer;
  double? boostBase;
  double? boostSpeed;
  bool subsOn = true;
  static const speeds = [1.0, 1.25, 1.5, 2.0];
  Timer? progressTimer;
  bool initialized = false;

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
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!initialized) {
      initialized = true;
      _activate(index);
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) {
      sessions[feed[index].episodeId]?.controller?.pause();
      _saveProgress();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    progressTimer?.cancel();
    overlayTimer?.cancel();
    boostTimer?.cancel();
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
    if (!mounted) return;
    final controller = sessions[feed[index].episodeId]?.controller;
    if (controller == null || !controller.value.isInitialized) return;
    AppRuntimeScope.maybeOf(context)?.saveProgress(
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
      if (active && !c.value.isPlaying && !entry.value.ended) {
        c.setPlaybackSpeed(boostSpeed ?? speed);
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

  void _applySpeed(double v) {
    sessions[feed[index].episodeId]?.controller?.setPlaybackSpeed(v);
  }

  void _boostStart() {
    boostTimer?.cancel();
    boostBase = speed;
    var step = 0;
    setState(() => boostSpeed = boostSteps[0]);
    _applySpeed(boostSteps[0]);
    boostTimer = Timer.periodic(const Duration(milliseconds: 900), (t) {
      if (step >= boostSteps.length - 1) return t.cancel();
      step++;
      if (!mounted) return;
      setState(() => boostSpeed = boostSteps[step]);
      _applySpeed(boostSteps[step]);
    });
  }

  void _boostEnd() {
    boostTimer?.cancel();
    if (boostSpeed == null) return;
    final base = boostBase ?? speed;
    if (mounted) setState(() => boostSpeed = null);
    _applySpeed(base);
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
                if (d.localPosition.dx >
                    MediaQuery.of(context).size.width / 2) {
                  _boostStart();
                }
              },
              onLongPressEnd: (_) => _boostEnd(),
              onLongPressCancel: _boostEnd,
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
                    onRetry: () {
                      session.error = null;
                      _prepare(session);
                    },
                  );
                },
              ),
            ),
          ),
          if (boostSpeed != null)
            Positioned(
                top: 0,
                left: 0,
                right: 0,
                child: SafeArea(
                    child: Center(
                        child: IgnorePointer(
                            child: Container(
                  margin: const EdgeInsets.only(top: 12),
                  padding:
                      const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                  decoration: BoxDecoration(
                      color: Colors.black54,
                      borderRadius: BorderRadius.circular(18)),
                  child: Text(
                      '>> ${boostSpeed!.toStringAsFixed(boostSpeed! * 4 == (boostSpeed! * 4).roundToDouble() && boostSpeed! % 0.5 == 0 ? 1 : 2)}x',
                      style: const TextStyle(
                          color: Colors.white, fontWeight: FontWeight.w800)),
                ))))),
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
    this.subsOn = true,
    super.key,
  });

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
                bottom: 64,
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
            if (ready)
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                child: VideoProgressIndicator(
                  controller,
                  allowScrubbing: true,
                  padding: const EdgeInsets.only(top: 14),
                  colors: const VideoProgressColors(
                    playedColor: EclipseColors.primary,
                    bufferedColor: Colors.white24,
                    backgroundColor: Colors.white12,
                  ),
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
