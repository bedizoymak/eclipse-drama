int _int(Object? v, [int fallback = 0]) {
  if (v is int) return v;
  if (v is num) return v.toInt();
  if (v is String) return int.tryParse(v) ?? fallback;
  return fallback;
}

List<String> _strings(Object? v) =>
    v is List ? v.whereType<String>().toList() : const [];

class AppApiException implements Exception {
  const AppApiException({
    required this.code,
    required this.message,
    this.requestId = '',
    this.statusCode = 0,
    this.details = const {},
  });

  final String code;
  final String message;
  final String requestId;
  final int statusCode;
  final Map<String, dynamic> details;

  bool get isUnauthorized => statusCode == 401;

  @override
  String toString() => '$code: $message';
}

class AppConfig {
  const AppConfig({
    this.name = 'Eclipse Stream',
    this.defaultLocale = 'en-US',
    this.supportedLocales = const ['en-US', 'tr-TR'],
    this.primaryColor,
  });

  final String name;
  final String defaultLocale;
  final List<String> supportedLocales;
  final String? primaryColor;

  factory AppConfig.fromJson(Map<String, dynamic> json) {
    final config = (json['config'] as Map<String, dynamic>?) ?? const {};
    final tenant = (config['tenant'] as Map<String, dynamic>?) ?? const {};
    final theme = (config['theme'] as Map<String, dynamic>?) ?? const {};
    final locales = _strings(tenant['supportedLocales']);
    return AppConfig(
      name: tenant['name'] as String? ?? 'Eclipse Stream',
      defaultLocale: tenant['defaultLocale'] as String? ?? 'en-US',
      supportedLocales: locales.isEmpty ? const ['en-US', 'tr-TR'] : locales,
      primaryColor: theme['primaryColor'] as String?,
    );
  }
}

class CatalogDrama {
  const CatalogDrama({
    required this.dramaId,
    required this.title,
    this.summary = '',
    this.posterUrl = '',
    this.episodeCount = 0,
    this.readyEpisodeCount = 0,
    this.language = '',
    this.tags = const [],
  });

  final String dramaId;
  final String title;
  final String summary;
  final String posterUrl;
  final int episodeCount;
  final int readyEpisodeCount;
  final String language;
  final List<String> tags;

  factory CatalogDrama.fromJson(Map<String, dynamic> json) {
    return CatalogDrama(
      dramaId: json['dramaId'] as String,
      title: json['title'] as String? ?? '',
      summary: json['summary'] as String? ?? '',
      posterUrl: json['posterUrl'] as String? ?? '',
      episodeCount: _int(json['episodeCount']),
      readyEpisodeCount: _int(json['readyEpisodeCount']),
      language: json['language'] as String? ?? '',
      tags: _strings(json['tags']),
    );
  }
}

class DramaEpisode {
  const DramaEpisode({
    required this.episodeId,
    required this.episodeNumber,
    required this.title,
    this.ready = true,
    this.durationSec = 0,
    this.thumbnailUrl,
    this.subtitles = const [],
  });

  final String episodeId;
  final int episodeNumber;
  final String title;
  final bool ready;
  final int durationSec;
  final String? thumbnailUrl;
  final List<EpisodeSubtitle> subtitles;

  factory DramaEpisode.fromJson(Map<String, dynamic> json) {
    return DramaEpisode(
      episodeId: json['episodeId'] as String,
      episodeNumber: _int(json['episodeNumber']),
      title: json['title'] as String? ?? 'Episode ${json['episodeNumber']}',
      ready: json['ready'] != false,
      durationSec: _int(json['durationSec']),
      thumbnailUrl: json['thumbnailUrl'] as String?,
      subtitles: ((json['subtitles'] as List<dynamic>?) ?? const [])
          .whereType<Map<String, dynamic>>()
          .where((t) => t['url'] is String)
          .map((t) => EpisodeSubtitle(
                lang: t['lang'] as String? ?? '',
                label: t['label'] as String? ?? '',
                url: t['url'] as String,
              ))
          .toList(),
    );
  }
}

class EpisodeSubtitle {
  const EpisodeSubtitle(
      {required this.lang, required this.label, required this.url});
  final String lang;
  final String label;
  final String url;
}

class DramaDetail {
  const DramaDetail({required this.drama, required this.episodes});

  final CatalogDrama drama;
  final List<DramaEpisode> episodes;

  factory DramaDetail.fromJson(Map<String, dynamic> json) {
    final drama = json['drama'] as Map<String, dynamic>;
    return DramaDetail(
      drama: CatalogDrama.fromJson(drama),
      episodes: ((drama['episodes'] as List<dynamic>?) ?? const [])
          .map((e) => DramaEpisode.fromJson(e as Map<String, dynamic>))
          .toList(),
    );
  }
}

class PlayAuthorization {
  const PlayAuthorization({
    required this.grantId,
    required this.playerUrl,
    required this.tokenExpiresAt,
    this.kind = 'mp4',
  });

  final String grantId;
  final String playerUrl;
  final String tokenExpiresAt;
  final String kind;

  factory PlayAuthorization.fromJson(Map<String, dynamic> json) {
    final playback = json['playback'] as Map<String, dynamic>;
    return PlayAuthorization(
      grantId: json['grantId'] as String? ?? '',
      playerUrl: playback['playerUrl'] as String,
      tokenExpiresAt: playback['tokenExpiresAt'] as String? ?? '',
      kind: playback['kind'] as String? ?? 'mp4',
    );
  }
}

class RemoteHistoryEntry {
  const RemoteHistoryEntry({
    required this.dramaId,
    required this.dramaTitle,
    required this.episodeId,
    required this.episodeTitle,
    required this.positionMs,
    required this.updatedAt,
  });

  final String dramaId;
  final String dramaTitle;
  final String episodeId;
  final String episodeTitle;
  final int positionMs;
  final DateTime updatedAt;

  factory RemoteHistoryEntry.fromJson(Map<String, dynamic> json) {
    return RemoteHistoryEntry(
      dramaId: json['dramaId'] as String,
      dramaTitle: json['dramaTitle'] as String? ?? '',
      episodeId: json['episodeId'] as String,
      episodeTitle: json['episodeTitle'] as String? ?? '',
      positionMs: _int(json['positionMs']),
      updatedAt: DateTime.tryParse(json['updatedAt'] as String? ?? '') ??
          DateTime.now(),
    );
  }
}

class ImportEpisode {
  const ImportEpisode({
    required this.number,
    required this.title,
    required this.status,
    this.error,
  });

  final int number;
  final String title;
  final String status;
  final String? error;

  bool get failed => status == 'failed';

  factory ImportEpisode.fromJson(Map<String, dynamic> json) {
    return ImportEpisode(
      number: _int(json['number']),
      title: json['title'] as String? ?? '',
      status: json['status'] as String? ?? 'pending',
      error: json['error'] as String?,
    );
  }
}

class ImportJob {
  const ImportJob({
    required this.id,
    required this.url,
    required this.status,
    this.done = 0,
    this.total = 0,
    this.title = '',
    this.coverUrl,
    this.dramaId,
    this.error,
    this.adapter,
    this.episodes = const [],
  });

  final String id;
  final String url;
  final String status;
  final int done;
  final int total;
  final String title;
  final String? coverUrl;
  final String? dramaId;
  final String? error;
  final String? adapter;
  final List<ImportEpisode> episodes;

  static const activeStatuses = {
    'queued',
    'fetching',
    'extracting',
    'validating',
    'importing',
  };

  bool get isActive => activeStatuses.contains(status);
  bool get isFailed => status == 'failed';
  bool get hasFailedEpisodes => episodes.any((e) => e.failed);

  factory ImportJob.fromJson(Map<String, dynamic> json) {
    final progress = (json['progress'] as Map<String, dynamic>?) ?? const {};
    return ImportJob(
      id: json['id'] as String,
      url: json['url'] as String? ?? '',
      status: json['status'] as String? ?? 'queued',
      done: _int(progress['done']),
      total: _int(progress['total']),
      title: json['title'] as String? ?? '',
      coverUrl: json['coverUrl'] as String?,
      dramaId: json['dramaId'] as String?,
      error: json['error'] as String?,
      adapter: json['adapter'] as String?,
      episodes: ((json['episodes'] as List<dynamic>?) ?? const [])
          .map((e) => ImportEpisode.fromJson(e as Map<String, dynamic>))
          .toList(),
    );
  }
}
