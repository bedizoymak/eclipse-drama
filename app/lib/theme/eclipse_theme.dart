import 'package:flutter/material.dart';

/// Eclipse Drama visual identity: near-black canvas, crimson accent, gold glow.
class EclipseColors {
  static const background = Color(0xFF07070B);
  static const surface = Color(0xFF14141C);
  static const surfaceHigh = Color(0xFF1D1D28);
  static const primary = Color(0xFFE50914);
  static const gold = Color(0xFFFFC857);
  static const muted = Color(0xFF9AA3B2);
}

Color eclipsePrimary(String? hex) {
  final raw = hex?.trim().replaceFirst('#', '');
  if (raw == null || !RegExp(r'^[0-9a-fA-F]{6}$').hasMatch(raw)) {
    return EclipseColors.primary;
  }
  return Color(int.parse('FF$raw', radix: 16));
}

ThemeData eclipseTheme(Color primary) {
  final scheme = ColorScheme.fromSeed(
    seedColor: primary,
    brightness: Brightness.dark,
    primary: primary,
    surface: EclipseColors.surface,
  );
  return ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    scaffoldBackgroundColor: EclipseColors.background,
    canvasColor: EclipseColors.background,
    appBarTheme: const AppBarTheme(
      backgroundColor: EclipseColors.background,
      elevation: 0,
      scrolledUnderElevation: 0,
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: EclipseColors.surface,
      indicatorColor: primary.withValues(alpha: 0.22),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: EclipseColors.surfaceHigh,
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: BorderSide.none,
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
    ),
  );
}
