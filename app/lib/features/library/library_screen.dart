import 'package:flutter/material.dart';

import '../../app/app_runtime.dart';
import '../../core/api/models.dart';
import '../../theme/eclipse_theme.dart';
import '../../widgets/poster.dart';
import '../home/home_screen.dart';

class LibraryScreen extends StatelessWidget {
  const LibraryScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final runtime = AppRuntimeScope.of(context);
    final strings = runtime.strings;
    final catalogById = {for (final d in runtime.catalog) d.dramaId: d};
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if (importsEnabled) FilledButton.tonalIcon(
          key: const Key('library-add-url'),
          onPressed: () => openImport(context),
          icon: const Icon(Icons.add_link_rounded),
          label: Text(strings.addDramaUrl),
        ),
        if (importsEnabled) const SizedBox(height: 18),
        _title(strings.favorites),
        if (runtime.favorites.isEmpty)
          _empty(strings.noFavorites)
        else
          SizedBox(
            height: 200,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              itemCount: runtime.favorites.length,
              separatorBuilder: (_, __) => const SizedBox(width: 10),
              itemBuilder: (context, i) {
                final d = runtime.favorites[i];
                return SizedBox(
                  width: 110,
                  child: InkWell(
                    onTap: () => openDrama(context, d),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                            child: Poster(
                                url: runtime.url(d.posterUrl), title: d.title)),
                        const SizedBox(height: 4),
                        Text(d.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontSize: 12)),
                      ],
                    ),
                  ),
                );
              },
            ),
          ),
        const SizedBox(height: 18),
        _title(strings.watchHistory),
        if (runtime.watchHistory.isEmpty)
          _empty(strings.noWatchHistory)
        else
          for (final h in runtime.watchHistory)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: SizedBox(
                width: 44,
                height: 60,
                child: Poster(
                  url: runtime.url(catalogById[h.dramaId]?.posterUrl),
                  title: h.dramaTitle,
                  radius: 8,
                ),
              ),
              title: Text(h.dramaTitle),
              subtitle: Text(h.episodeTitle),
              trailing: const Icon(Icons.play_circle_outline),
              onTap: () => openDrama(
                context,
                catalogById[h.dramaId] ??
                    CatalogDrama(dramaId: h.dramaId, title: h.dramaTitle),
              ),
            ),
      ],
    );
  }

  Widget _title(String t) => Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: Text(t,
            style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900)),
      );

  Widget _empty(String t) =>
      Text(t, style: const TextStyle(color: EclipseColors.muted));
}
