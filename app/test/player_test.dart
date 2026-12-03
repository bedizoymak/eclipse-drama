import 'package:eclipse_drama/app/app_runtime.dart';
import 'package:eclipse_drama/core/api/api_client.dart';
import 'package:eclipse_drama/core/api/models.dart';
import 'package:eclipse_drama/features/player/player_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fakes.dart';

void main() {
  test('token refresh threshold', () {
    final soon = PlayAuthorization(grantId: 'g', playerUrl: 'u', tokenExpiresAt: DateTime.now().toUtc().add(const Duration(seconds: 10)).toIso8601String());
    final later = PlayAuthorization(grantId: 'g', playerUrl: 'u', tokenExpiresAt: DateTime.now().toUtc().add(const Duration(minutes: 10)).toIso8601String());
    expect(playbackTokenNeedsRefresh(soon), isTrue);
    expect(playbackTokenNeedsRefresh(later), isFalse);
    expect(playbackTokenNeedsRefresh(PlayAuthorization(grantId: 'g', playerUrl: 'u', tokenExpiresAt: 'bad')), isTrue);
  });

  testWidgets('opens at requested episode, authorizes it and preloads the next (no video backend in test)', (tester) async {
    final played = <String>[];
    final transport = FakeTransport((r) {
      if (r.path == '/play') {
        played.add(r.body!['episodeId'] as String);
        return json(200, {
          'grantId': 'g',
          'playback': {'playerUrl': 'http://s/m.mp4', 'tokenExpiresAt': DateTime.now().toUtc().add(const Duration(minutes: 15)).toIso8601String(), 'kind': 'mp4'}
        });
      }
      return json(200, {'items': []});
    });
    final runtime = AppRuntime(
      client: EclipseApiClient(baseUri: Uri.parse('http://s'), token: 't', transport: transport),
      serverUrl: 'http://s',
      onSignOut: () {},
    );
    const eps = [
      DramaEpisode(episodeId: 'e1', episodeNumber: 1, title: 'Episode 1'),
      DramaEpisode(episodeId: 'e2', episodeNumber: 2, title: 'Episode 2'),
      DramaEpisode(episodeId: 'e3', episodeNumber: 3, title: 'Episode 3'),
    ];
    await tester.pumpWidget(MaterialApp(
      home: AppRuntimeScope(
        runtime: runtime,
        child: const PlayerScreen(dramaId: 'd', episodeId: 'e2', dramaTitle: 'D', episodes: eps, enableNativeVideo: false),
      ),
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(played.first, 'e2');
    expect(played, contains('e3'), reason: 'next episode is preloaded');
    expect(played, isNot(contains('e1')));
    expect(find.text('D · Episode 2'), findsOneWidget);

    // swipe up -> episode 3 becomes active
    await tester.fling(find.byType(PageView), const Offset(0, -600), 2000);
    await tester.pumpAndSettle();
    expect(find.text('D · Episode 3'), findsOneWidget);
    runtime.dispose();
  });
  testWidgets('press-and-hold on the right side ramps 1.25 -> 1.5 -> 1.75 -> 2.0, release hides it; left side does nothing', (tester) async {
    final transport = FakeTransport((r) => r.path == '/play'
        ? json(200, {'grantId': 'g', 'playback': {'playerUrl': 'http://s/m.mp4', 'tokenExpiresAt': DateTime.now().toUtc().add(const Duration(minutes: 15)).toIso8601String(), 'kind': 'mp4'}})
        : json(200, {'items': []}));
    final runtime = AppRuntime(client: EclipseApiClient(baseUri: Uri.parse('http://s'), token: 't', transport: transport), serverUrl: 'http://s', onSignOut: () {});
    await tester.pumpWidget(MaterialApp(home: AppRuntimeScope(runtime: runtime, child: const PlayerScreen(dramaId: 'd', episodeId: 'e1', dramaTitle: 'D', episodes: [DramaEpisode(episodeId: 'e1', episodeNumber: 1, title: 'Episode 1')], enableNativeVideo: false))));
    await tester.pump(const Duration(milliseconds: 50));
    final size = tester.getSize(find.byType(PageView));
    final left = await tester.startGesture(Offset(size.width * 0.25, size.height * 0.5));
    await tester.pump(const Duration(seconds: 1));
    expect(find.textContaining('x', findRichText: false).evaluate().where((e) => (e.widget as Text).data!.startsWith('>>')), isEmpty);
    await left.up();
    final g = await tester.startGesture(Offset(size.width * 0.75, size.height * 0.5));
    await tester.pump(const Duration(milliseconds: 600));
    expect(find.text('>> 1.25x'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 900));
    expect(find.text('>> 1.5x'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 900));
    expect(find.text('>> 1.75x'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 900));
    expect(find.text('>> 2.0x'), findsOneWidget);
    await g.up();
    await tester.pump();
    expect(find.textContaining('>>'), findsNothing);
    runtime.dispose();
  });
}
