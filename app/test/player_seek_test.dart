import 'package:eclipse_drama/app/app_runtime.dart';
import 'package:eclipse_drama/core/api/api_client.dart';
import 'package:eclipse_drama/core/api/models.dart';
import 'package:eclipse_drama/features/player/hold_seek.dart';
import 'package:eclipse_drama/features/player/player_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:video_player_platform_interface/video_player_platform_interface.dart';

import 'fake_video_platform.dart';
import 'fakes.dart';

const ms = Duration(milliseconds: 1);
const total = Duration(minutes: 4, seconds: 36); // 276 s

late FakeVideoPlatform video;

Future<AppRuntime> openPlayer(WidgetTester tester) async {
  tester.view.physicalSize = const Size(390 * 3, 844 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  video = FakeVideoPlatform(duration: total);
  VideoPlayerPlatform.instance = video;
  final transport = FakeTransport((r) => r.path == '/play'
      ? json(200, {
          'grantId': 'g',
          'playback': {
            'playerUrl': 'http://s/m.mp4',
            'tokenExpiresAt': DateTime.now()
                .toUtc()
                .add(const Duration(minutes: 15))
                .toIso8601String(),
            'kind': 'mp4'
          }
        })
      : json(200, {'items': []}));
  final runtime = AppRuntime(
    client: EclipseApiClient(
        baseUri: Uri.parse('http://s'), token: 't', transport: transport),
    serverUrl: 'http://s',
    onSignOut: () {},
    autoRefreshInterval: Duration.zero,
  );
  await tester.pumpWidget(MaterialApp(
    home: AppRuntimeScope(
      runtime: runtime,
      child: const PlayerScreen(
        dramaId: 'd',
        episodeId: 'e1',
        dramaTitle: 'D',
        episodes: [DramaEpisode(episodeId: 'e1', episodeNumber: 1, title: 'Episode 1')],
      ),
    ),
  ));
  for (var i = 0; i < 5; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
  expect(video.playing, isTrue, reason: 'episode autoplays');
  return runtime;
}

Future<void> closePlayer(WidgetTester tester, AppRuntime runtime) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 6));
  runtime.dispose();
}

String? holdLabel(WidgetTester tester) {
  final f = find.byKey(const Key('player-hold-rate'));
  return f.evaluate().isEmpty ? null : (tester.widget<Text>(f).data);
}

Offset side(WidgetTester tester, {required bool right}) {
  final size = tester.getSize(find.byType(PageView));
  return Offset(size.width * (right ? 0.70 : 0.30), size.height * 0.45);
}

/// Jumps the media position while playing and lets the controller poll it.
Future<void> seekWhilePlaying(WidgetTester tester, Duration p) async {
  video.setPosition(p);
  await tester.pump(const Duration(milliseconds: 100));
  await tester.pump(const Duration(milliseconds: 100));
}

void main() {
  testWidgets('hold right: continuous ramp ×1.50 @1.00 s, ×1.78 @1.55 s, ×2.00 @2.00 s, cap, release restores',
      (tester) async {
    final runtime = await openPlayer(tester);
    await seekWhilePlaying(tester, const Duration(seconds: 30));
    final g = await tester.startGesture(side(tester, right: true));
    await tester.pump(const Duration(milliseconds: 500)); // long press recognised
    expect(holdLabel(tester), '▶▶ ×1.01');
    final p0 = video.position;

    await tester.pump(ms * 1000);
    expect(holdLabel(tester), '▶▶ ×1.50');
    expect(video.rate, closeTo(1.50, 1e-9));
    await tester.pump(ms * 550);
    expect(holdLabel(tester), '▶▶ ×1.78');
    expect(video.rate, closeTo(1.775, 1e-9));
    await tester.pump(ms * 450);
    expect(holdLabel(tester), '▶▶ ×2.00');
    expect(video.rate, closeTo(2.0, 1e-9));
    await tester.pump(const Duration(seconds: 2));
    expect(holdLabel(tester), '▶▶ ×2.00', reason: 'stays capped');
    expect(video.rate, 2.0);
    // 4 s held = 3.0001 s (ramp) + 2 s × 2.0 of media
    final travelled = (video.position - p0).inMicroseconds / 1e6;
    expect(travelled, closeTo(holdDistance(4.0), 0.05));
    expect(video.speeds.every((s) => s >= 1.0 && s <= 2.0), isTrue);

    await g.up();
    await tester.pump();
    expect(holdLabel(tester), isNull);
    expect(video.rate, 1.0, reason: 'previous speed restored');
    expect(video.playing, isTrue, reason: 'previous playing state kept');
    await closePlayer(tester, runtime);
  });

  testWidgets('hold left: rewinds with the same curve via controlled seeks, then resumes',
      (tester) async {
    final runtime = await openPlayer(tester);
    await seekWhilePlaying(tester, const Duration(seconds: 60));
    final g = await tester.startGesture(side(tester, right: false));
    await tester.pump(const Duration(milliseconds: 500));
    expect(holdLabel(tester), '◀◀ ×1.01');
    expect(video.playing, isFalse, reason: 'rewind pauses and seeks');
    expect(video.speeds.where((s) => s < 0), isEmpty,
        reason: 'never asks the player for a negative rate');

    await tester.pump(ms * 1000);
    expect(holdLabel(tester), '◀◀ ×1.50');
    final at1 = video.seeks.last;
    await tester.pump(ms * 550);
    expect(holdLabel(tester), '◀◀ ×1.78');
    final at155 = video.seeks.last;
    await tester.pump(ms * 450);
    expect(holdLabel(tester), '◀◀ ×2.00');
    final at2 = video.seeks.last;
    double sec(Duration d) => d.inMicroseconds / 1e6;
    // Same distances as fast-forward covers over the same hold times.
    expect(sec(at1 - at155), closeTo(holdDistance(1.55) - holdDistance(1.0), 1e-3));
    expect(sec(at155 - at2), closeTo(holdDistance(2.0) - holdDistance(1.55), 1e-3));
    final start = at1 + Duration(microseconds: (holdDistance(1.0) * 1e6).round());
    // 60 s + 0.2 s settle + 0.5 s long-press wait (still playing), minus poll lag
    expect(sec(start), closeTo(60.7, 0.15));
    await tester.pump(const Duration(seconds: 1));
    final at3 = video.seeks.last;
    expect(sec(at2 - at3), closeTo(2.0, 1e-3), reason: '×2.00 cap: 2 s per s');

    await g.up();
    await tester.pump();
    expect(holdLabel(tester), isNull);
    expect(sec(video.position), closeTo(sec(start) - holdDistance(3.0), 0.05));
    expect(video.playing, isTrue, reason: 'was playing -> resumes');
    expect(video.rate, 1.0);
    await closePlayer(tester, runtime);
  });

  testWidgets('episode boundaries: rewind stops at 0:00, forward stops before the end without auto-advancing',
      (tester) async {
    final runtime = await openPlayer(tester);
    await seekWhilePlaying(tester, const Duration(seconds: 2));
    var g = await tester.startGesture(side(tester, right: false));
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pump(const Duration(seconds: 3));
    expect(video.seeks.last, Duration.zero);
    expect(find.byKey(const Key('player-hold-time')), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const Key('player-hold-time'))).data, '0:00');
    await g.up();
    await tester.pump();
    expect(video.position, Duration.zero);
    expect(video.playing, isTrue);

    // Forward from 2 s before the end, while paused.
    await tester.tapAt(side(tester, right: true)); // tap toggles pause
    await tester.pump(const Duration(milliseconds: 400));
    expect(video.playing, isFalse);
    video.setPosition(total - const Duration(seconds: 2));
    await tester.pump(const Duration(milliseconds: 100));
    g = await tester.startGesture(side(tester, right: true));
    await tester.pump(const Duration(milliseconds: 500));
    for (var i = 0; i < 12; i++) {
      await tester.pump(const Duration(milliseconds: 250));
    }
    expect(video.playing, isFalse, reason: 'clamped at the end');
    expect(video.position, total - const Duration(milliseconds: 600));
    await g.up();
    await tester.pump(const Duration(seconds: 1));
    expect(video.playing, isFalse, reason: 'was paused -> stays paused');
    expect(video.position, total - const Duration(milliseconds: 600));
    expect(find.text('D · Episode 1'), findsWidgets);
    await closePlayer(tester, runtime);
  });

  testWidgets('progress bar: drag follows the finger with target time, release seeks, play state kept',
      (tester) async {
    final runtime = await openPlayer(tester);
    final bar = tester.getRect(find.byKey(const Key('player-seekbar')));
    final y = bar.bottom - 6;
    final g = await tester.startGesture(Offset(bar.left + bar.width * 0.20, y));
    await g.moveTo(Offset(bar.left + bar.width * 0.50, y));
    await g.moveTo(Offset(bar.left + bar.width * 0.75, y));
    await tester.pump();
    expect(find.byKey(const Key('player-seekbar-bubble')), findsOneWidget);
    expect(find.text('3:27 / 4:36'), findsOneWidget); // 75 % of 276 s
    final played = tester.widget<LinearProgressIndicator>(
        find.byKey(const Key('player-seekbar-played')));
    expect(played.value, closeTo(0.75, 0.01), reason: 'bar follows the finger');
    await g.moveTo(Offset(bar.left + bar.width * 0.25, y)); // and back
    await tester.pump();
    expect(find.text('1:09 / 4:36'), findsOneWidget);
    await g.up();
    await tester.pump();
    expect(video.seeks.last.inSeconds, 69);
    expect(video.playing, isTrue);
    expect(find.byKey(const Key('player-seekbar-bubble')), findsNothing);

    // Paused stays paused; a long touch on the bar never starts a hold.
    await tester.tapAt(side(tester, right: false));
    await tester.pump(const Duration(milliseconds: 400));
    expect(video.playing, isFalse);
    final g2 = await tester.startGesture(Offset(bar.left + bar.width * 0.10, y));
    await tester.pump(const Duration(milliseconds: 1500));
    expect(holdLabel(tester), isNull, reason: 'bar touch does not trigger hold');
    await g2.moveTo(Offset(bar.left + bar.width * 0.60, y));
    await tester.pump();
    await g2.up();
    await tester.pump();
    expect(video.seeks.last.inMilliseconds, closeTo(276000 * 0.60, 600));
    expect(video.playing, isFalse);
    expect(holdLabel(tester), isNull);
    await closePlayer(tester, runtime);
  });

  testWidgets('+10 s button jumps forward, keeps play state and stops before the end',
      (tester) async {
    final runtime = await openPlayer(tester);
    await seekWhilePlaying(tester, const Duration(seconds: 30));
    await tester.tap(find.byKey(const Key('player-skip-forward')));
    await tester.pump(const Duration(milliseconds: 100));
    expect(video.seeks.last.inMilliseconds, closeTo(40000, 300)); // +10 s from ~30 s (playback advanced a few frames)
    expect(video.playing, isTrue);

    await seekWhilePlaying(tester, total - const Duration(seconds: 3));
    await tester.tap(find.byKey(const Key('player-skip-forward')));
    await tester.pump(const Duration(milliseconds: 100));
    expect(video.seeks.last, total - const Duration(milliseconds: 500));
    await closePlayer(tester, runtime);
  });

  testWidgets('progress bar sits above the home indicator, clear of the screen edges',
      (tester) async {
    tester.view.padding = const FakeViewPadding(bottom: 34 * 3);
    final runtime = await openPlayer(tester);
    final bar = tester.getRect(find.byKey(const Key('player-seekbar')));
    expect(bar.bottom, lessThanOrEqualTo(844 - 34), reason: 'not in the home-indicator swipe zone');
    expect(bar.left, greaterThanOrEqualTo(16));
    expect(bar.right, lessThanOrEqualTo(390 - 16));
    expect(find.byKey(const Key('player-seekbar-thumb')), findsOneWidget);
    await closePlayer(tester, runtime);
  });
}
