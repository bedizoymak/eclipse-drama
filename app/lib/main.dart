import 'dart:io' show Directory;

import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:path_provider/path_provider.dart';

import 'app/eclipse_app.dart';
import 'core/cache/video_cache.dart';
import 'core/carplay/carplay_bridge.dart';
import 'core/session/session_store.dart';

/// Disk cache budget for downloaded episodes (least-recently-used eviction).
const int kVideoCacheBytes = int.fromEnvironment(
      'VIDEO_CACHE_MB',
      defaultValue: 1024,
    ) *
    1024 *
    1024;

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  CarPlayBridge.instance.start();
  VideoCache? cache;
  if (!kIsWeb) {
    final dir = await getApplicationCacheDirectory();
    cache = VideoCache(
      directory: Directory('${dir.path}/video_cache'),
      maxBytes: kVideoCacheBytes,
    );
  }
  runApp(EclipseApp(store: SecureSessionStore(), videoCache: cache));
}
