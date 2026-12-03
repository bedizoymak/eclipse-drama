import 'dart:async';
import 'dart:io';

import 'package:http/http.dart' as http;

/// Bounded on-disk cache of episode videos (LRU by last access).
///
/// * [lookup] returns a cached file (and marks it recently used).
/// * [prefetch] downloads an episode in the background; concurrent calls for
///   the same key share one download.
/// * Total size never stays above [maxBytes]: least-recently-used files are
///   evicted after every download (files in [protect] are never evicted).
class VideoCache {
  VideoCache({
    required this.directory,
    this.maxBytes = 1024 * 1024 * 1024,
    http.Client? client,
  }) : _client = client ?? http.Client();

  final Directory directory;
  final int maxBytes;
  final http.Client _client;
  final Map<String, Future<File?>> _inflight = {};

  String _name(String key) =>
      '${key.replaceAll(RegExp(r'[^A-Za-z0-9._-]'), '_')}.mp4';

  File _file(String key) => File('${directory.path}/${_name(key)}');

  Future<File?> lookup(String key) async {
    final f = _file(key);
    if (await f.exists() && await f.length() > 0) {
      await f.setLastModified(DateTime.now()); // LRU touch
      return f;
    }
    return null;
  }

  /// Downloads [url] into the cache (no-op when already cached).
  Future<File?> prefetch(String key, Uri url,
      {Set<String> protect = const {}}) {
    return _inflight[key] ??= _download(key, url, protect).whenComplete(() {
      _inflight.remove(key);
    });
  }

  Future<File?> _download(String key, Uri url, Set<String> protect) async {
    final hit = await lookup(key);
    if (hit != null) return hit;
    await directory.create(recursive: true);
    final part = File('${_file(key).path}.part');
    IOSink? sink;
    try {
      final res = await _client.send(http.Request('GET', url));
      if (res.statusCode != 200) return null;
      final len = res.contentLength;
      if (len != null && len > maxBytes) return null; // would never fit
      sink = part.openWrite();
      var got = 0;
      await for (final chunk in res.stream) {
        got += chunk.length;
        if (got > maxBytes) {
          throw const FormatException('video larger than cache');
        }
        sink.add(chunk);
      }
      await sink.close();
      sink = null;
      if (len != null && got != len) {
        await part.delete();
        return null;
      }
      final done = await part.rename(_file(key).path);
      await evict(protect: {_name(key), ...protect});
      return done;
    } catch (_) {
      await sink?.close().catchError((_) {});
      if (await part.exists()) await part.delete();
      return null;
    }
  }

  Future<int> sizeBytes() async {
    if (!await directory.exists()) return 0;
    var total = 0;
    await for (final e in directory.list()) {
      if (e is File && e.path.endsWith('.mp4')) total += await e.length();
    }
    return total;
  }

  /// Deletes least-recently-used files until the cache fits in [maxBytes].
  Future<void> evict({Set<String> protect = const {}}) async {
    if (!await directory.exists()) return;
    final files = <File>[];
    await for (final e in directory.list()) {
      if (e is File && e.path.endsWith('.mp4')) files.add(e);
    }
    final stats = {for (final f in files) f: await f.stat()};
    var total = stats.values.fold<int>(0, (a, s) => a + s.size);
    files.sort((a, b) => stats[a]!.modified.compareTo(stats[b]!.modified));
    for (final f in files) {
      if (total <= maxBytes) break;
      final name = f.uri.pathSegments.last;
      if (protect.contains(name)) continue;
      total -= stats[f]!.size;
      await f.delete();
    }
  }

  Future<void> clear() async {
    if (await directory.exists()) await directory.delete(recursive: true);
  }
}
