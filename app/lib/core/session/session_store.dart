import 'package:shared_preferences/shared_preferences.dart';

/// Persists the server URL, bearer token and chosen language.
///
/// NOTE: shared_preferences is plain storage (localStorage on web). For a
/// private single-user app this is acceptable; swap for flutter_secure_storage
/// on iOS/Android if the device is shared.
abstract class SessionStore {
  Future<SessionData> load();
  Future<void> save({String? serverUrl, String? token, String? locale});
  Future<void> clearToken();
}

class SessionData {
  const SessionData({this.serverUrl, this.token, this.locale});

  final String? serverUrl;
  final String? token;
  final String? locale;

  bool get isConnected =>
      (serverUrl?.isNotEmpty ?? false) && (token?.isNotEmpty ?? false);
}

class PrefsSessionStore implements SessionStore {
  static const _server = 'eclipse.serverUrl';
  static const _token = 'eclipse.token';
  static const _locale = 'eclipse.locale';

  @override
  Future<SessionData> load() async {
    final p = await SharedPreferences.getInstance();
    return SessionData(
      serverUrl: p.getString(_server),
      token: p.getString(_token),
      locale: p.getString(_locale),
    );
  }

  @override
  Future<void> save({String? serverUrl, String? token, String? locale}) async {
    final p = await SharedPreferences.getInstance();
    if (serverUrl != null) await p.setString(_server, serverUrl);
    if (token != null) await p.setString(_token, token);
    if (locale != null) await p.setString(_locale, locale);
  }

  @override
  Future<void> clearToken() async {
    final p = await SharedPreferences.getInstance();
    await p.remove(_token);
  }
}

class MemorySessionStore implements SessionStore {
  MemorySessionStore([this.data = const SessionData()]);

  SessionData data;

  @override
  Future<SessionData> load() async => data;

  @override
  Future<void> save({String? serverUrl, String? token, String? locale}) async {
    data = SessionData(
      serverUrl: serverUrl ?? data.serverUrl,
      token: token ?? data.token,
      locale: locale ?? data.locale,
    );
  }

  @override
  Future<void> clearToken() async {
    data = SessionData(serverUrl: data.serverUrl, locale: data.locale);
  }
}
