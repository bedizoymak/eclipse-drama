import 'package:flutter/material.dart';

/// Eclipse Drama visual identity: deep navy canvas, electric-blue accent, ice-blue glow
/// (matches the EC crescent logo; same palette as the Tizen TV app).
class EclipseColors {
  static const background = Color(0xFF050B16);
  static const surface = Color(0xFF0D1A2C);
  static const surfaceHigh = Color(0xFF16283F);
  static const primary = Color(0xFF1E88E5);
  static const gold = Color(0xFF7FD6FF);
  static const muted = Color(0xFF9AB0C8);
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
