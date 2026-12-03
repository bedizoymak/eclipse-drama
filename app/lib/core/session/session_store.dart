import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Persists the server URL, bearer token and chosen language.
///
/// The token and server URL live in the platform secure store (iOS Keychain);
/// only the non-sensitive language preference uses shared_preferences.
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

class SecureSessionStore implements SessionStore {
  SecureSessionStore([FlutterSecureStorage? storage])
      : _s = storage ??
            const FlutterSecureStorage(
              iOptions: IOSOptions(
                accessibility: KeychainAccessibility.first_unlock_this_device,
              ),
            );

  final FlutterSecureStorage _s;
  static const _server = 'eclipse.serverUrl';
  static const _token = 'eclipse.token';
  static const _locale = 'eclipse.locale';

  @override
  Future<SessionData> load() async {
    final p = await SharedPreferences.getInstance();
    // One-time migration: a token left in plain prefs by earlier builds is wiped.
    await p.remove(_token);
    return SessionData(
      serverUrl: await _s.read(key: _server),
      token: await _s.read(key: _token),
      locale: p.getString(_locale),
    );
  }

  @override
  Future<void> save({String? serverUrl, String? token, String? locale}) async {
    if (serverUrl != null) await _s.write(key: _server, value: serverUrl);
    if (token != null) await _s.write(key: _token, value: token);
    if (locale != null) {
      final p = await SharedPreferences.getInstance();
      await p.setString(_locale, locale);
    }
  }

  @override
  Future<void> clearToken() => _s.delete(key: _token);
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
