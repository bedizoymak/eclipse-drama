import 'dart:convert';

import 'package:http/http.dart' as http;

import 'models.dart';

abstract class AdapterTransport {
  Future<AdapterResponse> send(AdapterRequest request);
}

class AdapterRequest {
  const AdapterRequest({
    required this.method,
    required this.path,
    this.headers = const {},
    this.body,
  });

  final String method;
  final String path;
  final Map<String, String> headers;
  final Map<String, dynamic>? body;
}

class AdapterResponse {
  const AdapterResponse({required this.statusCode, required this.body});

  final int statusCode;
  final String body;
}

class HttpTransport implements AdapterTransport {
  HttpTransport(this.baseUri, {http.Client? client})
      : _client = client ?? http.Client();

  final Uri baseUri;
  final http.Client _client;

  @override
  Future<AdapterResponse> send(AdapterRequest request) async {
    final base = baseUri.toString().replaceAll(RegExp(r'/+$'), '');
    final uri = Uri.parse('$base${request.path}');
    final headers = {
      'content-type': 'application/json; charset=utf-8',
      ...request.headers,
    };
    final body = request.body == null ? null : jsonEncode(request.body);
    final http.Response response = switch (request.method) {
      'GET' => await _client.get(uri, headers: headers),
      'POST' => await _client.post(uri, headers: headers, body: body),
      'PUT' => await _client.put(uri, headers: headers, body: body),
      'DELETE' => await _client.delete(uri, headers: headers),
      _ => throw UnsupportedError('Unsupported method ${request.method}'),
    };
    return AdapterResponse(
      statusCode: response.statusCode,
      body: utf8.decode(response.bodyBytes),
    );
  }
}

/// Talks to the self-hosted Eclipse backend with a bearer token.
class EclipseApiClient {
  EclipseApiClient({
    required this.baseUri,
    this.token,
    AdapterTransport? transport,
    this.onUnauthorized,
  }) : transport = transport ?? HttpTransport(baseUri);

  final Uri baseUri;
  final String? token;
  final AdapterTransport transport;
  final void Function()? onUnauthorized;

  /// Resolves server-relative media URLs against the server base.
  String resolveUrl(String url) {
    if (url.isEmpty || Uri.tryParse(url)?.hasScheme == true) return url;
    final base = baseUri.toString().replaceAll(RegExp(r'/+$'), '');
    return url.startsWith('/') ? '$base$url' : '$base/$url';
  }

  /// POST /auth/login. Returns the bearer token.
  Future<String> login(String password) async {
    final json = await _send(AdapterRequest(
      method: 'POST',
      path: '/auth/login',
      body: {'password': password},
    ));
    final token = json['token'] as String?;
    if (token == null || token.isEmpty) {
      throw const AppApiException(
        code: 'APP_BAD_RESPONSE',
        message: 'Server did not return a token.',
      );
    }
    return token;
  }

  Future<AppConfig> fetchConfig() async =>
      AppConfig.fromJson(await _send(_get('/config')));

  Future<List<CatalogDrama>> fetchCatalog({String query = ''}) async {
    final q = query.trim();
    final json = await _send(
      _get(
          q.isEmpty ? '/catalog' : '/catalog?q=${Uri.encodeQueryComponent(q)}'),
    );
    return (json['items'] as List<dynamic>)
        .map((e) => CatalogDrama.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<DramaDetail> fetchDrama(String dramaId) async => DramaDetail.fromJson(
        await _send(_get('/dramas/${Uri.encodeComponent(dramaId)}')),
      );

  Future<PlayAuthorization> authorizePlayback({
    required String dramaId,
    required String episodeId,
  }) async {
    final json = await _send(AdapterRequest(
      method: 'POST',
      path: '/play',
      headers: _auth,
      body: {'dramaId': dramaId, 'episodeId': episodeId},
    ));
    return PlayAuthorization.fromJson(json);
  }

  Future<List<CatalogDrama>> fetchFavorites() async {
    final json = await _send(_get('/favorites'));
    return (json['items'] as List<dynamic>)
        .map((e) => CatalogDrama.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<void> setFavorite(String dramaId, bool favorite) async {
    await _send(AdapterRequest(
      method: 'PUT',
      path: '/favorites/${Uri.encodeComponent(dramaId)}',
      headers: _auth,
      body: {'favorite': favorite},
    ));
  }

  Future<List<RemoteHistoryEntry>> fetchHistory() async {
    final json = await _send(_get('/history'));
    return (json['items'] as List<dynamic>)
        .map((e) => RemoteHistoryEntry.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<void> saveHistory({
    required String dramaId,
    required String episodeId,
    required int positionMs,
  }) async {
    await _send(AdapterRequest(
      method: 'PUT',
      path: '/history',
      headers: _auth,
      body: {
        'dramaId': dramaId,
        'episodeId': episodeId,
        'positionMs': positionMs,
      },
    ));
  }

  // ---- imports
  /// Returns null when the server skipped a duplicate (200 {skipped:true}).
  Future<ImportJob?> createImport({
    required String url,
    bool rightsConfirmed = false,
    String? rightsNote,
    String? onDuplicate,
  }) async {
    final json = await _send(AdapterRequest(
      method: 'POST',
      path: '/imports',
      headers: _auth,
      body: {
        'url': url,
        if (rightsConfirmed) 'rightsConfirmed': true,
        if (rightsNote != null && rightsNote.isNotEmpty)
          'rightsNote': rightsNote,
        if (onDuplicate != null) 'onDuplicate': onDuplicate,
      },
    ));
    final job = json['job'];
    if (job is! Map<String, dynamic>) return null;
    return ImportJob.fromJson(job);
  }

  Future<List<ImportJob>> fetchImports() async {
    final json = await _send(_get('/imports'));
    return (json['items'] as List<dynamic>)
        .map((e) => ImportJob.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<ImportJob> retryImport(String id) async {
    final json = await _send(AdapterRequest(
      method: 'POST',
      path: '/imports/${Uri.encodeComponent(id)}/retry',
      headers: _auth,
    ));
    return ImportJob.fromJson(json['job'] as Map<String, dynamic>);
  }

  Future<void> deleteImport(String id) async {
    await _send(AdapterRequest(
      method: 'DELETE',
      path: '/imports/${Uri.encodeComponent(id)}',
      headers: _auth,
    ));
  }

  Map<String, String> get _auth =>
      token == null ? const {} : {'authorization': 'Bearer $token'};

  AdapterRequest _get(String path) =>
      AdapterRequest(method: 'GET', path: path, headers: _auth);

  Future<Map<String, dynamic>> _send(AdapterRequest request) async {
    final AdapterResponse response;
    try {
      response = await transport.send(request);
    } catch (e) {
      throw AppApiException(
        code: 'APP_NETWORK',
        message: 'Cannot reach the server: $e',
      );
    }
    Map<String, dynamic> decoded = const {};
    try {
      final raw = jsonDecode(response.body);
      if (raw is Map<String, dynamic>) decoded = raw;
    } catch (_) {}
    if (response.statusCode >= 400) {
      final error = decoded['error'];
      final map = error is Map<String, dynamic> ? error : <String, dynamic>{};
      final exception = AppApiException(
        code: map['code'] as String? ?? 'HTTP_${response.statusCode}',
        message: map['message'] as String? ?? 'Request failed.',
        requestId: map['requestId'] as String? ?? '',
        statusCode: response.statusCode,
        details: map,
      );
      if (response.statusCode == 401 && request.path != '/auth/login') {
        onUnauthorized?.call();
      }
      throw exception;
    }
    return decoded;
  }
}
