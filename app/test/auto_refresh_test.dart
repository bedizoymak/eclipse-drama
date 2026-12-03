import 'package:eclipse_drama/app/app_runtime.dart';
import 'package:eclipse_drama/core/api/api_client.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fakes.dart';

void main() {
  test('catalog auto-refresh picks up a drama imported in the background', () async {
    var imported = false;
    final transport = FakeTransport((r) {
      final base = happyBackend(r);
      if (r.path.split('?').first == '/catalog' && imported) {
        return json(200, {'items': [dramaJson('d1', 'Night Court'), dramaJson('d2', 'Blue Hour'), dramaJson('d3', 'Fresh Import', eps: 5)]});
      }
      return base;
    });
    final rt = AppRuntime(
      client: EclipseApiClient(baseUri: Uri.parse('http://s'), token: 'tok123', transport: transport),
      serverUrl: 'http://s',
      onSignOut: () {},
      autoRefreshInterval: const Duration(milliseconds: 40),
    );
    await rt.bootstrap();
    expect(rt.catalog.map((d) => d.title), ['Night Court', 'Blue Hour']);
    var notified = 0;
    rt.addListener(() => notified++);
    imported = true; // import finishes on the server while the user is elsewhere
    await Future<void>.delayed(const Duration(milliseconds: 150));
    expect(rt.catalog.map((d) => d.title), contains('Fresh Import'));
    expect(notified, 1, reason: 'notifies once on change, not on every poll');
    rt.dispose();
  });
}
