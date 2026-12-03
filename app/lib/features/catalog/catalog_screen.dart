import 'dart:async';

import 'package:flutter/material.dart';

import '../../app/app_runtime.dart';
import '../../core/api/models.dart';
import '../../theme/eclipse_theme.dart';
import '../../widgets/poster.dart';
import '../home/home_screen.dart';

/// Catalog grid with server-side search.
class CatalogScreen extends StatefulWidget {
  const CatalogScreen({super.key});

  @override
  State<CatalogScreen> createState() => _CatalogScreenState();
}

class _CatalogScreenState extends State<CatalogScreen> {
  final controller = TextEditingController();
  Timer? debounce;
  List<CatalogDrama>? results;
  bool searching = false;
  Object? error;

  @override
  void dispose() {
    debounce?.cancel();
    controller.dispose();
    super.dispose();
  }

  void _onChanged(String value) {
    debounce?.cancel();
    debounce = Timer(const Duration(milliseconds: 300), () => _search(value));
  }

  Future<void> _search(String value) async {
    final q = value.trim();
    if (q.isEmpty) {
      setState(() {
        results = null;
        error = null;
      });
      return;
    }
    setState(() => searching = true);
    try {
      final found = await AppRuntimeScope.of(context).search(q);
      if (mounted && controller.text.trim() == q) {
        setState(() {
          results = found;
          error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => error = e);
    } finally {
      if (mounted) setState(() => searching = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final runtime = AppRuntimeScope.of(context);
    final strings = runtime.strings;
    final items = results ?? runtime.catalog;
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
          child: TextField(
            key: const Key('catalog-search'),
            controller: controller,
            onChanged: _onChanged,
            textInputAction: TextInputAction.search,
            decoration: InputDecoration(
              hintText: strings.searchDrama,
              prefixIcon: const Icon(Icons.search),
              suffixIcon: controller.text.isEmpty
                  ? null
                  : IconButton(
                      icon: const Icon(Icons.close),
                      onPressed: () {
                        controller.clear();
                        _search('');
                      },
                    ),
            ),
          ),
        ),
        if (searching) const LinearProgressIndicator(minHeight: 2),
        if (error != null)
          Padding(
            padding: const EdgeInsets.all(12),
            child: Text('${strings.serverUnavailable}: $error',
                style: const TextStyle(color: EclipseColors.gold)),
          ),
        Expanded(
          child: items.isEmpty
              ? Center(
                  child: Text(
                    results != null ? strings.noResults : strings.emptyCatalog,
                    style: const TextStyle(color: EclipseColors.muted),
                    textAlign: TextAlign.center,
                  ),
                )
              : GridView.builder(
                  padding: const EdgeInsets.all(16),
                  gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
                    maxCrossAxisExtent: 150,
                    childAspectRatio: 0.56,
                    crossAxisSpacing: 10,
                    mainAxisSpacing: 12,
                  ),
                  itemCount: items.length,
                  itemBuilder: (context, i) {
                    final d = items[i];
                    return InkWell(
                      borderRadius: BorderRadius.circular(14),
                      onTap: () => openDrama(context, d),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(
                              child: Poster(
                                  url: runtime.url(d.posterUrl),
                                  title: d.title)),
                          const SizedBox(height: 6),
                          Text(d.title,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                  fontWeight: FontWeight.w800, fontSize: 12)),
                          Text(strings.episodesReady(d.readyEpisodeCount),
                              style: const TextStyle(
                                  color: EclipseColors.muted, fontSize: 11)),
                        ],
                      ),
                    );
                  },
                ),
        ),
      ],
    );
  }
}
