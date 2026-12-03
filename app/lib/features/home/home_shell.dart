import 'package:flutter/material.dart';

import '../../app/app_runtime.dart';
import '../catalog/catalog_screen.dart';
import '../library/library_screen.dart';
import '../settings/settings_screen.dart';
import 'home_screen.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int index = 0;

  @override
  Widget build(BuildContext context) {
    final strings = AppRuntimeScope.of(context).strings;
    const pages = [
      HomeScreen(),
      CatalogScreen(),
      LibraryScreen(),
      SettingsScreen(),
    ];
    return Scaffold(
      body: SafeArea(child: IndexedStack(index: index, children: pages)),
      bottomNavigationBar: NavigationBar(
        selectedIndex: index,
        onDestinationSelected: (v) {
          setState(() => index = v);
          if (v == 2) AppRuntimeScope.of(context).refreshLibrary();
        },
        destinations: [
          NavigationDestination(
              icon: const Icon(Icons.home_outlined), label: strings.home),
          NavigationDestination(
              icon: const Icon(Icons.search), label: strings.catalog),
          NavigationDestination(
              icon: const Icon(Icons.video_library_outlined),
              label: strings.library),
          NavigationDestination(
              icon: const Icon(Icons.settings_outlined),
              label: strings.settings),
        ],
      ),
    );
  }
}
