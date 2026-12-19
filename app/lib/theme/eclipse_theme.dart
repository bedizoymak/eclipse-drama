import 'package:flutter/material.dart';

/// Eclipse Stream visual identity (Eclipse Muhendislik corporate palette): navy canvas, cyan accent, light-cyan glow.
class EclipseColors {
  static const background = Color(0xFF07111D);
  static const surface = Color(0xFF0C1B2E);
  static const surfaceHigh = Color(0xFF122740);
  static const primary = Color(0xFF22A8E0);
  static const gold = Color(0xFF3DB8EC);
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
    fontFamily: 'Inter',
    textTheme: const TextTheme(
      displayLarge: TextStyle(fontFamily: 'Archivo'),
      displayMedium: TextStyle(fontFamily: 'Archivo'),
      displaySmall: TextStyle(fontFamily: 'Archivo'),
      headlineLarge: TextStyle(fontFamily: 'Archivo'),
      headlineMedium: TextStyle(fontFamily: 'Archivo'),
      headlineSmall: TextStyle(fontFamily: 'Archivo'),
      titleLarge: TextStyle(fontFamily: 'Archivo'),
    ),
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
