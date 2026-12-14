import 'dart:async';

import 'package:flutter/widgets.dart';

import '../core/api/api_client.dart';
import '../core/api/models.dart';
import '../core/cache/video_cache.dart';
import '../core/carplay/carplay_bridge.dart';
import '../core/i18n/app_strings.dart';
import '../features/tv/tv_remote.dart';

class AppRuntime extends ChangeNotifier {
  AppRuntime({
    required this.client,
    required this.serverUrl,
    required this.onSignOut,
    this.onLocaleChanged,
    this.localeCode = 'en-US',
    this.videoCache,
    this.autoRefreshInterval = const Duration(seconds: 15),
  });

  final EclipseApiClient client;
  final String serverUrl;
  final VoidCallback onSignOut;
  final void Function(String locale)? onLocaleChanged;

  /// Bounded on-disk episode cache (null on web).
  final VideoCache? videoCache;

  /// How often the catalog is re-checked so background imports show up.
  final Duration autoRefreshInterval;
  Timer? _autoRefresh;
  bool _disposed = false;

  /// Watch history saved from the car screen refreshes Continue Watching here.
  StreamSubscription<CarPlayEvent>? _carPlay;

  /// Phone -> Samsung TV remote (created on first use).
  TvRemote get tv => _tv ??= TvRemote();
  TvRemote? _tv;

  String localeCode;
  AppConfig config = const AppConfig();
  List<CatalogDrama> catalog = const [];
  bool loading = false;
  Object? error;

  final Map<String, CatalogDrama> _favorites = {};
  List<PlaybackHistoryEntry> _history = const [];
  final Map<String, RemoteHistoryEntry> _resume = {};

  AppStrings get strings => AppStrings(localeCode);
  List<String> get supportedLocaleCodes => const ['en-US', 'tr-TR'];
  List<CatalogDrama> get favorites => List.unmodifiable(_favorites.values);
  List<PlaybackHistoryEntry> get watchHistory => _history;

  String url(String? raw) => client.resolveUrl(raw ?? '');

  Future<void> bootstrap() async {
    _carPlay ??= CarPlayBridge.instance.events.listen((event) {
      if (event != CarPlayEvent.historyChanged || _disposed) return;
      _loadLibrary().then((_) {
        if (!_disposed) notifyListeners();
      });
    });
    loading = true;
    error = null;
    notifyListeners();
    try {
      config = await client.fetchConfig();
      catalog = await client.fetchCatalog();
      await _loadLibrary();
    } catch (e) {
      error = e;
    } finally {
      loading = false;
      notifyListeners();
    }
    _startAutoRefresh();
  }

  String _fingerprint(List<CatalogDrama> items) => items
      .map((d) =>
          '${d.dramaId}:${d.episodeCount}:${d.readyEpisodeCount}:${d.title}')
      .join('|');

  void _startAutoRefresh() {
    _autoRefresh?.cancel();
    if (_disposed || autoRefreshInterval == Duration.zero) return;
    _autoRefresh = Timer.periodic(autoRefreshInterval, (_) => pollCatalog());
  }

  /// Re-reads the catalog and notifies listeners only when something changed
  /// (new drama, new/ready episodes). Failures are ignored (retried next tick).
  Future<bool> pollCatalog() async {
    try {
      final next = await client.fetchCatalog();
      if (_disposed || _fingerprint(next) == _fingerprint(catalog))
        return false;
      catalog = next;
      notifyListeners();
      return true;
    } catch (_) {
      return false;
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _autoRefresh?.cancel();
    _carPlay?.cancel();
    _tv?.dispose();
    super.dispose();
  }

  Future<void> refreshCatalog() async {
    try {
      catalog = await client.fetchCatalog();
      error = null;
    } catch (e) {
      error = e;
    }
    notifyListeners();
  }

  Future<List<CatalogDrama>> search(String query) =>
      client.fetchCatalog(query: query);

  Future<void> _loadLibrary() async {
    try {
      final favs = await client.fetchFavorites();
      final hist = await client.fetchHistory();
      _favorites
        ..clear()
        ..addEntries(favs.map((d) => MapEntry(d.dramaId, d)));
      _history = hist
          .map((h) => PlaybackHistoryEntry(
                dramaId: h.dramaId,
                dramaTitle: h.dramaTitle,
                episodeId: h.episodeId,
                episodeTitle: h.episodeTitle,
                watchedAt: h.updatedAt,
              ))
          .toList();
      _resume
        ..clear()
        ..addEntries(hist.map((h) => MapEntry(h.dramaId, h)));
    } catch (_) {
      // Library sync is best effort.
    }
  }

  Future<void> refreshLibrary() async {
    await _loadLibrary();
    notifyListeners();
  }

  Future<DramaDetail> fetchDrama(String id) => client.fetchDrama(id);

  Future<PlayAuthorization> authorizePlayback({
    required String dramaId,
    required String episodeId,
  }) =>
      client.authorizePlayback(dramaId: dramaId, episodeId: episodeId);

  bool isFavorite(String dramaId) => _favorites.containsKey(dramaId);

  void toggleFavorite(CatalogDrama drama) {
    final was = isFavorite(drama.dramaId);
    if (was) {
      _favorites.remove(drama.dramaId);
    } else {
      _favorites[drama.dramaId] = drama;
    }
    notifyListeners();
    client.setFavorite(drama.dramaId, !was).catchError((_) {});
  }

  RemoteHistoryEntry? resumePointFor(String dramaId) => _resume[dramaId];

  void recordPlayback({
    required String dramaId,
    required String dramaTitle,
    required String episodeId,
    required String episodeTitle,
  }) {
    final entry = PlaybackHistoryEntry(
      dramaId: dramaId,
      dramaTitle: dramaTitle,
      episodeId: episodeId,
      episodeTitle: episodeTitle,
      watchedAt: DateTime.now().toUtc(),
    );
    _history = [
      entry,
      ..._history.where((h) => h.dramaId != dramaId),
    ];
    notifyListeners();
  }

  void saveProgress({
    required String dramaId,
    required String episodeId,
    required int positionMs,
  }) {
    final prev = _resume[dramaId];
    _resume[dramaId] = RemoteHistoryEntry(
      dramaId: dramaId,
      dramaTitle: prev?.dramaTitle ?? '',
      episodeId: episodeId,
      episodeTitle: prev?.episodeTitle ?? '',
      positionMs: positionMs,
      updatedAt: DateTime.now().toUtc(),
    );
    client
        .saveHistory(
          dramaId: dramaId,
          episodeId: episodeId,
          positionMs: positionMs,
        )
        .catchError((_) {});
  }

  void setLocale(String next) {
    if (next == localeCode) return;
    localeCode = next;
    onLocaleChanged?.call(next);
    notifyListeners();
  }

  void signOut() => onSignOut();
}

class AppRuntimeScope extends InheritedNotifier<AppRuntime> {
  const AppRuntimeScope({
    required AppRuntime runtime,
    required super.child,
    super.key,
  }) : super(notifier: runtime);

  static AppRuntime of(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<AppRuntimeScope>();
    assert(scope != null, 'AppRuntimeScope is missing.');
    return scope!.notifier!;
  }

  static AppRuntime? maybeOf(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<AppRuntimeScope>()?.notifier;
}

class PlaybackHistoryEntry {
  const PlaybackHistoryEntry({
    required this.dramaId,
    required this.dramaTitle,
    required this.episodeId,
    required this.episodeTitle,
    required this.watchedAt,
  });

  final String dramaId;
  final String dramaTitle;
  final String episodeId;
  final String episodeTitle;
  final DateTime watchedAt;
}
