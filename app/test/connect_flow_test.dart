import 'package:eclipse_drama/app/eclipse_app.dart';
import 'package:eclipse_drama/core/session/session_store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fakes.dart';

void main() {
  testWidgets('first run shows Connect; wrong password errors; right password reaches home', (tester) async {
    final store = MemorySessionStore();
    final transport = FakeTransport((r) => happyBackend(r));
    await tester.pumpWidget(EclipseApp(store: store, transportFactory: (_) => transport));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('connect-submit')), findsOneWidget);

    await tester.enterText(find.byKey(const Key('connect-server')), 'http://nas.local:8080');
    await tester.enterText(find.byKey(const Key('connect-password')), 'wrong');
    await tester.tap(find.byKey(const Key('connect-submit')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('connect-error')), findsOneWidget);
    expect((await store.load()).token, isNull);

    await tester.enterText(find.byKey(const Key('connect-password')), 'secret');
    await tester.tap(find.byKey(const Key('connect-submit')));
    await tester.pumpAndSettle();

    final saved = await store.load();
    expect(saved.token, 'tok123');
    expect(saved.serverUrl, 'http://nas.local:8080');
    expect(find.byKey(const Key('connect-submit')), findsNothing);
    expect(find.text('Night Court'), findsWidgets); // catalog loaded from fake backend
  });

  testWidgets('stored session skips Connect; 401 sends user back to Connect', (tester) async {
    final store = MemorySessionStore(
      const SessionData(serverUrl: 'http://nas.local:8080', token: 'tok123'),
    );
    var tokenValid = true;
    final transport = FakeTransport((r) => tokenValid ? happyBackend(r) : json(401, {'error': {'code': 'APP_UNAUTHORIZED', 'message': 'Token required.'}}));
    await tester.pumpWidget(EclipseApp(store: store, transportFactory: (_) => transport));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('connect-submit')), findsNothing);
    expect(find.text('Night Court'), findsWidgets);

    // Server rotates token: next API call returns 401.
    tokenValid = false;
    transport.requests.clear();
    final transport2 = transport;
    // Simulate a failing call by refreshing catalog through the pull-to-refresh path.
    final scrollable = find.byType(Scrollable).first;
    await tester.fling(scrollable, const Offset(0, 400), 1000);
    await tester.pumpAndSettle();
    expect(transport2.requests, isNotEmpty);
    expect(find.byKey(const Key('connect-submit')), findsOneWidget);
    expect((await store.load()).token, isNull);
  });
}
