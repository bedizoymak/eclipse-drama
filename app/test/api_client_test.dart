import 'package:eclipse_drama/core/api/api_client.dart';
import 'package:eclipse_drama/core/api/models.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fakes.dart';

void main() {
  test('sends bearer token and parses catalog', () async {
    final t = FakeTransport((r) => happyBackend(r));
    final c = EclipseApiClient(baseUri: Uri.parse('http://s'), token: 'tok123', transport: t);
    final items = await c.fetchCatalog(query: 'night court');
    expect(items.map((d) => d.title), ['Night Court', 'Blue Hour']);
    expect(t.requests.single.headers['authorization'], 'Bearer tok123');
    expect(t.requests.single.path, '/catalog?q=night+court');
  });

  test('login returns token; wrong password throws without triggering onUnauthorized', () async {
    var unauthorized = 0;
    final c = EclipseApiClient(
      baseUri: Uri.parse('http://s'),
      transport: FakeTransport((r) => happyBackend(r)),
      onUnauthorized: () => unauthorized++,
    );
    expect(await c.login('secret'), 'tok123');
    await expectLater(c.login('bad'), throwsA(isA<AppApiException>()));
    expect(unauthorized, 0);
  });

  test('401 on an API call fires onUnauthorized', () async {
    var unauthorized = 0;
    final c = EclipseApiClient(
      baseUri: Uri.parse('http://s'),
      token: 'wrong',
      transport: FakeTransport((r) => happyBackend(r)),
      onUnauthorized: () => unauthorized++,
    );
    await expectLater(c.fetchCatalog(), throwsA(isA<AppApiException>()));
    expect(unauthorized, 1);
  });

  test('parses play response and resolves relative URLs', () async {
    final t = FakeTransport((r) => json(200, {
          'grantId': 'g',
          'playback': {'playerUrl': '/media/a.mp4?sig=1', 'tokenExpiresAt': '2999-01-01T00:00:00Z', 'kind': 'mp4'}
        }));
    final c = EclipseApiClient(baseUri: Uri.parse('http://s:8080/'), token: 't', transport: t);
    final auth = await c.authorizePlayback(dramaId: 'd', episodeId: 'e');
    expect(c.resolveUrl(auth.playerUrl), 'http://s:8080/media/a.mp4?sig=1');
    expect(t.requests.single.body, {'dramaId': 'd', 'episodeId': 'e'});
  });

  test('network failure becomes APP_NETWORK', () async {
    final c = EclipseApiClient(
      baseUri: Uri.parse('http://s'),
      transport: _Throwing(),
    );
    await expectLater(
      c.fetchConfig(),
      throwsA(isA<AppApiException>().having((e) => e.code, 'code', 'APP_NETWORK')),
    );
  });
}

class _Throwing implements AdapterTransport {
  @override
  Future<AdapterResponse> send(AdapterRequest request) => throw Exception('down');
}
