// Finding Samsung TVs and the phone's own address on the Wi-Fi network.
//
// Discovery is unicast: every host of the phone's /24 is asked for the MSF
// device document (GET http://<ip>:8001/api/v2/). This needs only the iOS
// Local Network permission (NSLocalNetworkUsageDescription) — no multicast
// entitlement, unlike SSDP — and the user can always type the TV's IP.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'tv_protocol.dart';

class FoundTv {
  const FoundTv({required this.ip, required this.name, this.model = ''});
  final String ip;
  final String name;
  final String model;
}

bool _private(String ip) =>
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    RegExp(r'^172\.(1[6-9]|2\d|3[01])\.').hasMatch(ip);

/// The phone's Wi-Fi IPv4 address (iOS: en0), or null when not on Wi-Fi.
Future<String?> localIPv4() async {
  try {
    final ifs = await NetworkInterface.list(type: InternetAddressType.IPv4);
    String? fallback;
    for (final i in ifs) {
      for (final a in i.addresses) {
        final ip = a.address;
        if (!_private(ip)) continue;
        if (i.name == 'en0' || i.name.startsWith('wlan')) return ip;
        if (!i.name.startsWith('pdp_ip') && !i.name.startsWith('utun')) {
          fallback ??= ip;
        }
      }
    }
    return fallback;
  } catch (_) {
    return null;
  }
}

/// Asks [ip] for its Samsung MSF device document.
Future<FoundTv?> probeTv(String ip,
    {Duration timeout = const Duration(milliseconds: 1500),
    int port = kMsfPort}) async {
  final client = HttpClient()..connectionTimeout = timeout;
  try {
    final req = await client
        .getUrl(Uri.parse('http://$ip:$port/api/v2/'))
        .timeout(timeout);
    final res = await req.close().timeout(timeout);
    if (res.statusCode != 200) return null;
    final body = await utf8.decodeStream(res).timeout(timeout);
    final j = jsonDecode(body);
    if (j is! Map) return null;
    final d = (j['device'] as Map?) ?? const {};
    final type = '${d['type'] ?? j['type'] ?? ''}';
    if (!type.toLowerCase().contains('tv') && d.isEmpty) return null;
    return FoundTv(
      ip: ip,
      name: '${d['name'] ?? j['name'] ?? 'Samsung TV'}',
      model: '${d['modelName'] ?? ''}',
    );
  } catch (_) {
    return null;
  } finally {
    client.close(force: true);
  }
}

/// Probes every host of [selfIp]'s /24 (a few seconds), yielding TVs as found.
Stream<FoundTv> scanSubnet(String selfIp,
    {int concurrency = 48,
    Duration timeout = const Duration(milliseconds: 1200)}) async* {
  final m = RegExp(r'^(\d+\.\d+\.\d+)\.(\d+)$').firstMatch(selfIp);
  if (m == null) return;
  final hosts = [
    for (var i = 1; i < 255; i++)
      if ('$i' != m.group(2)) '${m.group(1)}.$i'
  ];
  for (var k = 0; k < hosts.length; k += concurrency) {
    final batch = hosts.skip(k).take(concurrency);
    final found =
        await Future.wait(batch.map((h) => probeTv(h, timeout: timeout)));
    for (final f in found) {
      if (f != null) yield f;
    }
  }
}

bool isValidIPv4(String s) {
  final m = RegExp(r'^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$')
      .firstMatch(s.trim());
  return m != null &&
      [1, 2, 3, 4].every((g) => int.parse(m.group(g)!) <= 255);
}
