import 'package:flutter/material.dart';

import '../core/api/api_client.dart';
import '../core/cache/video_cache.dart';
import '../core/api/models.dart';
import '../core/session/session_store.dart';
import '../features/connect/connect_screen.dart';
import '../features/home/home_shell.dart';
import '../theme/eclipse_theme.dart';
import 'app_runtime.dart';

const String defaultApiBase =
    String.fromEnvironment('API_BASE', defaultValue: 'https://stream.eclipsemuhendislik.com');

typedef TransportFactory = AdapterTransport? Function(Uri baseUri);

class EclipseApp extends StatefulWidget {
  const EclipseApp({
    required this.store,
    this.transportFactory,
    this.videoCache,
    super.key,
  });

  final SessionStore store;

  /// Test hook: supply a fake transport for a given server.
  final TransportFactory? transportFactory;
  final VideoCache? videoCache;

  @override
  State<EclipseApp> createState() => _EclipseAppState();
}

class _EclipseAppState extends State<EclipseApp> {
  SessionData? session;
  AppRuntime? runtime;
  String? notice;
  String locale = _deviceLocale();

  static String _deviceLocale() {
    final code = WidgetsBinding.instance.platformDispatcher.locale.languageCode;
    return code == 'tr' ? 'tr-TR' : 'en-US';
  }

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    runtime?.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final data = await widget.store.load();
    if (data.locale != null) locale = data.locale!;
    if (data.isConnected) {
      _startRuntime(data.serverUrl!, data.token!);
    }
    if (mounted) setState(() => session = data);
  }

  EclipseApiClient _client(String serverUrl, String? token) {
    final base = Uri.parse(serverUrl);
    return EclipseApiClient(
      baseUri: base,
      token: token,
      transport: widget.transportFactory?.call(base),
      onUnauthorized: _handleUnauthorized,
    );
  }

  void _startRuntime(String serverUrl, String token) {
    runtime?.dispose();
    final rt = AppRuntime(
      client: _client(serverUrl, token),
      videoCache: widget.videoCache,
      serverUrl: serverUrl,
      localeCode: locale,
      onSignOut: _signOut,
      onLocaleChanged: (l) {
        locale = l;
        widget.store.save(locale: l);
        setState(() {});
      },
    );
    runtime = rt;
    rt.bootstrap();
  }

  void _handleUnauthorized() {
    if (runtime == null) return;
    _signOut(expired: true);
  }

  Future<void> _signOut({bool expired = false}) async {
    await widget.store.clearToken();
    runtime?.dispose();
    runtime = null;
    final data = await widget.store.load();
    if (!mounted) return;
    setState(() {
      session = data;
      notice = expired ? 'expired' : null;
    });
  }

  /// Used by ConnectScreen. Throws AppApiException on failure.
  Future<void> _connect(String serverUrl, String password) async {
    final cleaned = serverUrl.trim().replaceAll(RegExp(r'/+$'), '');
    final uri = Uri.tryParse(cleaned);
    if (uri == null || !uri.hasScheme || uri.host.isEmpty) {
      throw const AppApiException(
        code: 'APP_INVALID_URL',
        message: 'Enter a full address like https://my-server:8080',
      );
    }
    final token = await _client(cleaned, null).login(password);
    await widget.store.save(serverUrl: cleaned, token: token);
    final data = await widget.store.load();
    _startRuntime(cleaned, token);
    if (mounted) {
      setState(() {
        session = data;
        notice = null;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final rt = runtime;
    final primary = eclipsePrimary(rt?.config.primaryColor);
    final Widget home;
    if (session == null) {
      home = const Scaffold(body: Center(child: CircularProgressIndicator()));
    } else if (rt == null) {
      home = ConnectScreen(
        initialServerUrl: session!.serverUrl ?? defaultApiBase,
        locale: locale,
        sessionExpired: notice == 'expired',
        onConnect: _connect,
        onLocaleChanged: (l) {
          locale = l;
          widget.store.save(locale: l);
          setState(() {});
        },
      );
    } else {
      home = AppRuntimeScope(runtime: rt, child: const HomeShell());
    }
    return MaterialApp(
      title: 'Eclipse Stream',
      debugShowCheckedModeBanner: false,
      theme: eclipseTheme(primary),
      home: home,
    );
  }
}
