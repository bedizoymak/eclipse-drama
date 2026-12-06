import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:video_player/video_player.dart';

import '../../theme/eclipse_theme.dart';
import 'hold_seek.dart';

/// The episode progress bar, made seekable (with a grab handle).
///
/// It looks exactly like the previous `VideoProgressIndicator` (same two
/// stacked `LinearProgressIndicator`s and colours). Touch or drag it left or
/// right: the red fill follows the finger and a bubble shows the target time;
/// releasing seeks there and keeps the previous playing / paused state.
///
/// [onPointerActive] reports when a finger is down on the bar so the player can
/// ignore its video-area press-and-hold gesture for that touch.
class SeekBar extends StatefulWidget {
  const SeekBar({
    required this.controller,
    this.onPointerActive,
    this.touchHeight = 40,
    super.key,
  });

  final VideoPlayerController controller;
  final ValueChanged<bool>? onPointerActive;

  /// Height of the (invisible) touch area; the visible bar stays 4 px.
  final double touchHeight;

  static const colors = VideoProgressColors(
    playedColor: EclipseColors.primary,
    bufferedColor: Colors.white24,
    backgroundColor: Colors.white12,
  );

  @override
  State<SeekBar> createState() => SeekBarState();
}

class SeekBarState extends State<SeekBar> {
  /// Target position (0..1) while the finger is on the bar, else null.
  double? dragFraction;
  bool _wasPlaying = false;

  VideoPlayerController get _c => widget.controller;

  Duration _target(double f) {
    final total = _c.value.duration;
    // Stay just inside the episode so a release never jumps to the next one.
    final maxMs = math.max(0, total.inMilliseconds - 500);
    return Duration(
        milliseconds: (f * total.inMilliseconds).round().clamp(0, maxMs));
  }

  void _start(double f) {
    if (!_c.value.isInitialized) return;
    _wasPlaying = _c.value.isPlaying;
    setState(() => dragFraction = f.clamp(0.0, 1.0));
  }

  void _update(double f) {
    if (dragFraction == null) return;
    setState(() => dragFraction = f.clamp(0.0, 1.0));
  }

  Future<void> _commit() async {
    final f = dragFraction;
    if (f == null) return;
    final target = _target(f);
    await _c.seekTo(target);
    // Keep whatever state the episode was in before the touch.
    if (_wasPlaying && !_c.value.isPlaying) await _c.play();
    if (!_wasPlaying && _c.value.isPlaying) await _c.pause();
    if (mounted) setState(() => dragFraction = null);
  }

  void _cancel() {
    if (mounted) setState(() => dragFraction = null);
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(builder: (context, box) {
      final width = box.maxWidth;
      double frac(Offset p) => width <= 0 ? 0 : p.dx / width;
      return Listener(
        onPointerDown: (_) => widget.onPointerActive?.call(true),
        onPointerUp: (_) => widget.onPointerActive?.call(false),
        onPointerCancel: (_) => widget.onPointerActive?.call(false),
        child: GestureDetector(
          key: const Key('player-seekbar'),
          behavior: HitTestBehavior.opaque,
          onHorizontalDragStart: (d) => _start(frac(d.localPosition)),
          onHorizontalDragUpdate: (d) => _update(frac(d.localPosition)),
          onHorizontalDragEnd: (_) => _commit(),
          onHorizontalDragCancel: _cancel,
          onTapUp: (d) {
            _start(frac(d.localPosition));
            _commit();
          },
          // Press, hold, then slide: still scrubbing (and it claims the
          // touch, so the video's press-and-hold seek cannot start here).
          onLongPressStart: (d) => _start(frac(d.localPosition)),
          onLongPressMoveUpdate: (d) => _update(frac(d.localPosition)),
          onLongPressEnd: (_) => _commit(),
          onLongPressCancel: _cancel,
          child: SizedBox(
            height: widget.touchHeight,
            child: Stack(
              clipBehavior: Clip.none,
              children: [
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: 0,
                  child: ValueListenableBuilder<VideoPlayerValue>(
                    valueListenable: _c,
                    builder: (context, value, _) => _bars(value),
                  ),
                ),
                // Grab handle at the current position (bigger while dragging).
                ValueListenableBuilder<VideoPlayerValue>(
                  valueListenable: _c,
                  builder: (context, value, _) {
                    final d = value.duration.inMilliseconds;
                    final f = (dragFraction ??
                            (d == 0 ? 0.0 : value.position.inMilliseconds / d))
                        .clamp(0.0, 1.0);
                    final size = dragFraction != null ? 20.0 : 13.0;
                    final barH = dragFraction != null ? 6.0 : 4.0;
                    return Positioned(
                      left: f * width - size / 2,
                      bottom: barH / 2 - size / 2,
                      child: IgnorePointer(
                        child: Container(
                          key: const Key('player-seekbar-thumb'),
                          width: size,
                          height: size,
                          decoration: BoxDecoration(
                            color: SeekBar.colors.playedColor,
                            shape: BoxShape.circle,
                            border: Border.all(color: Colors.white, width: 2),
                            boxShadow: const [
                              BoxShadow(color: Colors.black54, blurRadius: 4),
                            ],
                          ),
                        ),
                      ),
                    );
                  },
                ),
                if (dragFraction != null)
                  Positioned(
                    left: (dragFraction! * width - 48).clamp(0.0,
                        math.max(0.0, width - 96)),
                    bottom: 12,
                    width: 96,
                    child: IgnorePointer(
                      child: Center(
                        child: Container(
                          key: const Key('player-seekbar-bubble'),
                          padding: const EdgeInsets.symmetric(
                              horizontal: 10, vertical: 4),
                          decoration: BoxDecoration(
                            color: Colors.black87,
                            borderRadius: BorderRadius.circular(12),
                          ),
                          child: Text(
                            '${formatClock(_target(dragFraction!))} / '
                            '${formatClock(_c.value.duration)}',
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 12,
                              fontWeight: FontWeight.w800,
                              fontFeatures: [FontFeature.tabularFigures()],
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      );
    });
  }

  /// Same structure and colours as `VideoProgressIndicator`.
  Widget _bars(VideoPlayerValue value) {
    final duration = value.duration.inMilliseconds;
    final position = value.position.inMilliseconds;
    final maxBuffering = duration == 0
        ? 0.0
        : value.buffered
                .map((r) => r.end.inMilliseconds)
                .fold<int>(0, math.max) /
            duration;
    final played = dragFraction ?? (duration == 0 ? 0.0 : position / duration);
    final barH = dragFraction != null ? 6.0 : 4.0;
    return Stack(
      fit: StackFit.passthrough,
      children: [
        LinearProgressIndicator(
          minHeight: barH,
          borderRadius: BorderRadius.circular(3),
          value: maxBuffering.clamp(0.0, 1.0),
          valueColor:
              AlwaysStoppedAnimation<Color>(SeekBar.colors.bufferedColor),
          backgroundColor: SeekBar.colors.backgroundColor,
        ),
        LinearProgressIndicator(
          key: const Key('player-seekbar-played'),
          minHeight: barH,
          borderRadius: BorderRadius.circular(3),
          value: played.clamp(0.0, 1.0),
          valueColor: AlwaysStoppedAnimation<Color>(SeekBar.colors.playedColor),
          backgroundColor: Colors.transparent,
        ),
      ],
    );
  }
}
