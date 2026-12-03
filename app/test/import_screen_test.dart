import 'package:eclipse_drama/app/app_runtime.dart';
import 'package:eclipse_drama/core/api/api_client.dart';
import 'package:eclipse_drama/features/imports/import_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fakes.dart';

void main() {
  testWidgets('rights prompt then duplicate dialog -> merge flow', (tester) async {
    final calls = <Map<String, dynamic>>[];
    const created = {'id': 'j9', 'url': 'u', 'status': 'queued', 'progress': {'done': 0, 'total': 0}, 'title': 'T'};
    var exists = false;
    final transport = FakeTransport((r) {
      if (r.method == 'GET') return json(200, {'items': exists ? [created] : []});
      calls.add(r.body!);
      if (r.body!['rightsConfirmed'] != true) {
        return json(422, {'error': {'code': 'NEEDS_RIGHTS_CONFIRMATION', 'message': 'Confirm rights'}});
      }
      if (r.body!['onDuplicate'] == null) {
        return json(409, {'error': {'code': 'DUPLICATE', 'message': 'Already imported', 'existingDramaId': 'd1'}});
      }
      exists = true;
      return json(202, {'job': created});
    });
    final runtime = AppRuntime(
      client: EclipseApiClient(baseUri: Uri.parse('http://s'), token: 't', transport: transport),
      serverUrl: 'http://s',
      onSignOut: () {},
    );
    await tester.pumpWidget(MaterialApp(
      home: AppRuntimeScope(runtime: runtime, child: const ImportScreen()),
    ));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('import-url')), 'http://example.org/drama');
    await tester.tap(find.byKey(const Key('import-submit')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('import-rights')), findsOneWidget);

    await tester.tap(find.byKey(const Key('import-rights')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('import-submit')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('duplicate-dialog')), findsOneWidget);

    await tester.tap(find.byKey(const Key('duplicate-merge')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(calls.last['onDuplicate'], 'merge');
    expect(find.byKey(const Key('job-j9')), findsOneWidget);
    expect(find.byKey(const Key('import-folder-hint')), findsOneWidget);
    runtime.dispose();
    // stop polling timer from the controller
    await tester.pumpWidget(const SizedBox());
  });
}
