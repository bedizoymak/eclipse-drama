import 'package:flutter/material.dart';

import '../theme/eclipse_theme.dart';

/// Network poster with a cinematic gradient fallback (no bundled stock art).
class Poster extends StatelessWidget {
  const Poster(
      {required this.url, required this.title, this.radius = 14, super.key});

  final String? url;
  final String title;
  final double radius;

  @override
  Widget build(BuildContext context) {
    final fallback = DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [
            Color.lerp(EclipseColors.surfaceHigh, EclipseColors.primary,
                (title.hashCode % 100) / 400)!,
            EclipseColors.background,
          ],
        ),
      ),
      child: Center(
        child: Text(
          title.isEmpty ? '' : title.characters.first.toUpperCase(),
          style: const TextStyle(
            color: Colors.white24,
            fontSize: 44,
            fontWeight: FontWeight.w900,
          ),
        ),
      ),
    );
    return ClipRRect(
      borderRadius: BorderRadius.circular(radius),
      child: (url == null || url!.isEmpty)
          ? fallback
          : Image.network(
              url!,
              fit: BoxFit.cover,
              width: double.infinity,
              height: double.infinity,
              gaplessPlayback: true,
              errorBuilder: (_, __, ___) => fallback,
              loadingBuilder: (_, child, progress) =>
                  progress == null ? child : fallback,
            ),
    );
  }
}
