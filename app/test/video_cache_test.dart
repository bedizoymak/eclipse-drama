import 'dart:async';
import 'dart:io';

import 'package:eclipse_drama/core/cache/video_cache.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

http.Client fakeServer(Map<String, int> sizes, {List<String>? hits}) =>
    MockClient.streaming((req, _) async {
      hits?.add(req.url.path);
      final size = sizes[req.url.path];
      if (size == null) return http.StreamedResponse(const Stream.empty(), 404);
      return http.StreamedResponse(
        Stream.value(List.filled(size, 7)),
        200,
        contentLength: size,
      );
    });

void main() {
  late Directory dir;
  setUp(() => dir = Directory.systemTemp.createTempSync('vc_test'));
  tearDown(() => dir.deleteSync(recursive: true));

  test('downloads once, then serves from disk', () async {
    final hits = <String>[];
    final c = VideoCache(directory: dir, maxBytes: 1000, client: fakeServer({'/a': 100}, hits: hits));
    expect(await c.lookup('a'), isNull);
    final f = await c.prefetch('a', Uri.parse('http://s/a'));
    expect(f, isNotNull);
    expect(await f!.length(), 100);
    expect(await c.lookup('a'), isNotNull);
    await c.prefetch('a', Uri.parse('http://s/a')); // already cached
    expect(hits.length, 1);
  });

  test('stays within the byte budget: least recently used files are evicted', () async {
    final c = VideoCache(
      directory: dir,
      maxBytes: 250,
      client: fakeServer({'/a': 100, '/b': 100, '/c': 100}),
    );
    await c.prefetch('a', Uri.parse('http://s/a'));
    await Future<void>.delayed(const Duration(milliseconds: 20));
    await c.prefetch('b', Uri.parse('http://s/b'));
    await Future<void>.delayed(const Duration(milliseconds: 20));
    await c.lookup('a'); // touch a => b becomes the oldest
    await Future<void>.delayed(const Duration(milliseconds: 20));
    await c.prefetch('c', Uri.parse('http://s/c'));
    expect(await c.sizeBytes(), lessThanOrEqualTo(250));
    expect(await c.lookup('b'), isNull, reason: 'oldest evicted');
    expect(await c.lookup('a'), isNotNull);
    expect(await c.lookup('c'), isNotNull);
  });

  test('failed or oversized downloads leave nothing behind', () async {
    final c = VideoCache(directory: dir, maxBytes: 50, client: fakeServer({'/big': 100}));
    expect(await c.prefetch('big', Uri.parse('http://s/big')), isNull);
    expect(await c.prefetch('missing', Uri.parse('http://s/missing')), isNull);
    expect(await c.sizeBytes(), 0);
    expect(dir.listSync().where((e) => e.path.endsWith('.part')), isEmpty);
  });

  test('concurrent prefetches of one key share a single download', () async {
    final hits = <String>[];
    final c = VideoCache(directory: dir, maxBytes: 1000, client: fakeServer({'/a': 10}, hits: hits));
    await Future.wait([
      c.prefetch('a', Uri.parse('http://s/a')),
      c.prefetch('a', Uri.parse('http://s/a')),
    ]);
    expect(hits.length, 1);
  });
}
