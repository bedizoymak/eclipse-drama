import 'package:flutter/material.dart';

import '../../app/app_runtime.dart';
import '../../core/api/models.dart';
import '../../theme/eclipse_theme.dart';
import '../../widgets/poster.dart';
import '../player/player_screen.dart';
import '../tv/tv_remote.dart';
import '../tv/tv_screen.dart';

class DramaDetailScreen extends StatefulWidget {
  const DramaDetailScreen({required this.drama, super.key});

  final CatalogDrama drama;

  @override
  State<DramaDetailScreen> createState() => _DramaDetailScreenState();
}

class _DramaDetailScreenState extends State<DramaDetailScreen> {
  DramaDetail? detail;
  Object? error;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (detail == null && error == null) _load();
  }

  Future<void> _load() async {
    try {
      final d =
          await AppRuntimeScope.of(context).fetchDrama(widget.drama.dramaId);
      if (mounted) setState(() => detail = d);
    } catch (e) {
      if (mounted) setState(() => error = e);
    }
  }

  Future<void> _play(DramaEpisode episode) async {
    final runtime = AppRuntimeScope.of(context);
    await Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => AppRuntimeScope(
          runtime: runtime,
          child: PlayerScreen(
            dramaId: widget.drama.dramaId,
            episodeId: episode.episodeId,
            dramaTitle: widget.drama.title,
            episodeTitle: episode.title,
            episodes: detail!.episodes,
          ),
        ),
      ),
    );
    // Coming back from the player: refresh the Resume label/target.
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final runtime = AppRuntimeScope.of(context);
    final strings = runtime.strings;
    final drama = detail?.drama ?? widget.drama;
    final episodes = detail?.episodes ?? const <DramaEpisode>[];
    final ready = episodes.where((e) => e.ready).toList();
    final resume = runtime.resumePointFor(drama.dramaId);
    final resumeEpisode =
        ready.where((e) => e.episodeId == resume?.episodeId).firstOrNull;
    final target = resumeEpisode ?? ready.firstOrNull;
    final fav = runtime.isFavorite(drama.dramaId);
    return Scaffold(
      appBar: AppBar(title: Text(drama.title)),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 32),
        children: [
          SizedBox(
            height: 260,
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(
                  width: 170,
                  child: Poster(
                      url: runtime.url(drama.posterUrl), title: drama.title),
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(drama.title,
                          style: const TextStyle(
                              fontSize: 22, fontWeight: FontWeight.w900)),
                      const SizedBox(height: 8),
                      Text(strings.episodesReady(drama.readyEpisodeCount),
                          style: const TextStyle(color: EclipseColors.muted)),
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          for (final t in drama.tags)
                            Chip(
                              label:
                                  Text(t, style: const TextStyle(fontSize: 11)),
                              visualDensity: VisualDensity.compact,
                            ),
                        ],
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          Row(
            children: [
              Expanded(
                child: FilledButton.icon(
                  key: const Key('detail-play'),
                  onPressed: target == null ? null : () => _play(target),
                  icon: const Icon(Icons.play_arrow_rounded),
                  label: Text(resumeEpisode != null
                      ? '${strings.resume} · ${resumeEpisode.title}'
                      : strings.startWatching),
                ),
              ),
              const SizedBox(width: 8),
              IconButton.filledTonal(
                key: const Key('detail-favorite'),
                tooltip: strings.favorites,
                onPressed: () => runtime.toggleFavorite(drama),
                icon: Icon(fav ? Icons.favorite : Icons.favorite_border,
                    color: fav ? EclipseColors.primary : null),
              ),
            ],
          ),
          const SizedBox(height: 8),
          OutlinedButton.icon(
            key: const Key('detail-play-on-tv'),
            onPressed: target == null
                ? null
                : () => openTvScreen(context,
                    request: TvPlayRequest(
                      dramaId: drama.dramaId,
                      episodeId: target.episodeId,
                      positionMs: resumeEpisode != null ? resume!.positionMs : 0,
                    )),
            icon: const Icon(Icons.cast_rounded),
            label: Text(resumeEpisode != null
                ? '${strings.playOnTv} · ${resumeEpisode.title}'
                : strings.playOnTv),
          ),
          if (drama.summary.isNotEmpty) ...[
            const SizedBox(height: 14),
            Text(drama.summary, style: const TextStyle(color: Colors.white70)),
          ],
          const SizedBox(height: 18),
          Text(strings.episodes,
              style:
                  const TextStyle(fontSize: 17, fontWeight: FontWeight.w900)),
          const SizedBox(height: 10),
          if (error != null)
            Text('${strings.serverUnavailable}: $error',
                style: const TextStyle(color: EclipseColors.gold))
          else if (detail == null)
            const LinearProgressIndicator()
          else
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final e in episodes)
                  ChoiceChip(
                    label: Text('${e.episodeNumber}'),
                    selected: e.episodeId == resume?.episodeId,
                    onSelected: e.ready ? (_) => _play(e) : null,
                  ),
              ],
            ),
        ],
      ),
    );
  }
}
