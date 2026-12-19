import 'package:flutter/material.dart';

import '../../app/app_runtime.dart';
import '../../core/api/models.dart';
import '../../theme/eclipse_theme.dart';
import '../../widgets/poster.dart';
import '../detail/drama_detail_screen.dart';
import '../imports/import_screen.dart';

void openDrama(BuildContext context, CatalogDrama drama) {
  Navigator.of(context).push(
    MaterialPageRoute(
      builder: (_) => AppRuntimeScope(
        runtime: AppRuntimeScope.of(context),
        child: DramaDetailScreen(drama: drama),
      ),
    ),
  );
}

/// Eclipse Stream builds pass --dart-define=IMPORTS=false: video import is disabled server-side.
const bool importsEnabled = bool.fromEnvironment('IMPORTS', defaultValue: false);

void openImport(BuildContext context) {
  final runtime = AppRuntimeScope.of(context);
  Navigator.of(context).push(
    MaterialPageRoute(
      builder: (_) => AppRuntimeScope(
        runtime: runtime,
        child: const ImportScreen(),
      ),
    ),
  );
}

class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final runtime = AppRuntimeScope.of(context);
    final strings = runtime.strings;
    final catalog = runtime.catalog;
    final featured = catalog.isNotEmpty ? catalog.first : null;
    final resumeList = runtime.watchHistory
        .map((h) => catalog.where((d) => d.dramaId == h.dramaId).firstOrNull)
        .whereType<CatalogDrama>()
        .toList();

    return RefreshIndicator(
      onRefresh: runtime.refreshCatalog,
      child: CustomScrollView(
        slivers: [
          SliverToBoxAdapter(
            child: SizedBox(
              height: 440,
              child: Stack(
                fit: StackFit.expand,
                children: [
                  Poster(
                    url: runtime.url(featured?.posterUrl),
                    title: featured?.title ?? '',
                    radius: 0,
                  ),
                  const DecoratedBox(
                    decoration: BoxDecoration(
                      gradient: LinearGradient(
                        begin: Alignment.topCenter,
                        end: Alignment.bottomCenter,
                        colors: [
                          Color(0xCC07111D),
                          Color(0x2207111D),
                          Color(0xFF07111D),
                        ],
                        stops: [0, 0.45, 1],
                      ),
                    ),
                  ),
                  Positioned(
                    left: 16,
                    right: 8,
                    top: 12,
                    child: Row(
                      children: [
                        Image.asset('assets/visuals/eclipse-mark.png',
                            width: 32, height: 32),
                        const SizedBox(width: 8),
                        const Expanded(
                          child: Text(
                            'Eclipse Stream',
                            style: TextStyle(
                                fontWeight: FontWeight.w900, fontSize: 17),
                          ),
                        ),
                        if (importsEnabled) IconButton.filledTonal(
                          key: const Key('home-add-url'),
                          tooltip: strings.addDramaUrl,
                          onPressed: () => openImport(context),
                          icon: const Icon(Icons.add_link_rounded),
                        ),
                      ],
                    ),
                  ),
                  if (featured != null)
                    Positioned(
                      left: 16,
                      right: 16,
                      bottom: 20,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            featured.title,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 36,
                              height: 1,
                              fontWeight: FontWeight.w900,
                            ),
                          ),
                          const SizedBox(height: 8),
                          Text(
                            featured.summary,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(color: Colors.white70),
                          ),
                          const SizedBox(height: 12),
                          FilledButton.icon(
                            onPressed: () => openDrama(context, featured),
                            icon: const Icon(Icons.play_arrow_rounded),
                            label: Text(strings.startWatching),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          ),
          if (runtime.loading)
            const SliverToBoxAdapter(
                child: LinearProgressIndicator(minHeight: 2)),
          if (runtime.error != null)
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        '${strings.serverUnavailable}: ${runtime.error}',
                        style: const TextStyle(color: EclipseColors.gold),
                      ),
                    ),
                    TextButton(
                      onPressed: runtime.bootstrap,
                      child: Text(strings.retry),
                    ),
                  ],
                ),
              ),
            ),
          if (catalog.isEmpty && !runtime.loading && runtime.error == null)
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Text(strings.emptyCatalog,
                    textAlign: TextAlign.center,
                    style: const TextStyle(color: EclipseColors.muted)),
              ),
            ),
          if (resumeList.isNotEmpty)
            SliverToBoxAdapter(
              child: _Rail(title: strings.continueWatching, items: resumeList),
            ),
          if (catalog.isNotEmpty)
            SliverToBoxAdapter(
              child: _Rail(title: strings.trendingNow, items: catalog),
            ),
          const SliverToBoxAdapter(child: SizedBox(height: 24)),
        ],
      ),
    );
  }
}

class _Rail extends StatelessWidget {
  const _Rail({required this.title, required this.items});

  final String title;
  final List<CatalogDrama> items;

  @override
  Widget build(BuildContext context) {
    final runtime = AppRuntimeScope.of(context);
    return Padding(
      padding: const EdgeInsets.only(top: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Text(title,
                style:
                    const TextStyle(fontSize: 18, fontWeight: FontWeight.w900)),
          ),
          const SizedBox(height: 10),
          SizedBox(
            height: 220,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 16),
              itemCount: items.length,
              separatorBuilder: (_, __) => const SizedBox(width: 10),
              itemBuilder: (context, i) {
                final d = items[i];
                return SizedBox(
                  width: 120,
                  child: InkWell(
                    borderRadius: BorderRadius.circular(14),
                    onTap: () => openDrama(context, d),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                            child: Poster(
                                url: runtime.url(d.posterUrl), title: d.title)),
                        const SizedBox(height: 6),
                        Text(d.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                                fontWeight: FontWeight.w800, fontSize: 12)),
                        Text(runtime.strings.episodesReady(d.readyEpisodeCount),
                            style: const TextStyle(
                                color: EclipseColors.muted, fontSize: 11)),
                      ],
                    ),
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}
