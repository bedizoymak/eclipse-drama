import 'dart:convert';

import 'package:eclipse_drama/core/api/api_client.dart';

typedef Handler = AdapterResponse? Function(AdapterRequest request);

class FakeTransport implements AdapterTransport {
  FakeTransport(this.handler);

  final Handler handler;
  final requests = <AdapterRequest>[];

  @override
  Future<AdapterResponse> send(AdapterRequest request) async {
    requests.add(request);
    return handler(request) ?? json(404, {'error': {'code': 'APP_NOT_FOUND', 'message': 'nope'}});
  }
}

AdapterResponse json(int status, Object body) =>
    AdapterResponse(statusCode: status, body: jsonEncode(body));

Map<String, dynamic> dramaJson(String id, String title, {int eps = 2}) => {
      'dramaId': id,
      'title': title,
      'summary': 'About $title',
      'posterUrl': '',
      'episodeCount': eps,
      'readyEpisodeCount': eps,
      'tags': ['Drama'],
    };

/// A minimal happy-path backend: config, catalog, library, login.
AdapterResponse? happyBackend(AdapterRequest r, {String password = 'secret'}) {
  final path = r.path.split('?').first;
  if (path == '/auth/login') {
    return r.body?['password'] == password
        ? json(200, {'token': 'tok123'})
        : json(401, {'error': {'code': 'APP_UNAUTHORIZED', 'message': 'Wrong password.'}});
  }
  if (r.headers['authorization'] != 'Bearer tok123') {
    return json(401, {'error': {'code': 'APP_UNAUTHORIZED', 'message': 'Token required.'}});
  }
  switch (path) {
    case '/config':
      return json(200, {'config': {'tenant': {'name': 'Eclipse Stream', 'defaultLocale': 'en-US', 'supportedLocales': ['en-US', 'tr-TR']}, 'theme': {'primaryColor': '#E50914'}}});
    case '/catalog':
      return json(200, {'items': [dramaJson('d1', 'Night Court'), dramaJson('d2', 'Blue Hour')]});
    case '/favorites':
    case '/history':
      return json(200, {'items': []});
  }
  return null;
}
