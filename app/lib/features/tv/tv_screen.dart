import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../app/app_runtime.dart';
import '../../core/api/models.dart';
import '../../core/i18n/app_strings.dart';
import '../../theme/eclipse_theme.dart';
import '../player/hold_seek.dart';
import 'tv_remote.dart';

/// Find / pair the Samsung TV app and control it.
class TvScreen extends StatefulWidget {
  const TvScreen({this.request, super.key});

  /// Episode to start on the TV as soon as it is connected.
  final TvPlayRequest? request;

  @override
  State<TvScreen> createState() => _TvScreenState();
}

class _TvScreenState extends State<TvScreen> {
  final ipCtl = TextEditingController();
  final codeCtl = TextEditingController();
  late TvRemote tv;
  bool started = false;
  double? drag;
  Timer? ticker;
  DramaDetail? detail;
  String? detailFor;
  String? codeError;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (started) return;
    started = true;
    tv = AppRuntimeScope.of(context).tv;
    tv.activate();
    if (widget.request != null) tv.playOnTv(widget.request!);
    // Position is extrapolated between the TV's ~1 s state updates.
    ticker = Timer.periodic(const Duration(milliseconds: 500), (_) {
      if (mounted && tv.state?.playing == true && drag == null) setState(() {});
    });
  }

  @override
  void dispose() {
    ticker?.cancel();
    ipCtl.dispose();
    codeCtl.dispose();
    super.dispose();
  }

  void _loadEpisodes(String dramaId) {
    if (detailFor == dramaId) return;
    detailFor = dramaId;
    AppRuntimeScope.of(context).fetchDrama(dramaId).then((d) {
      if (mounted && detailFor == dramaId) setState(() => detail = d);
    }).catchError((_) {});
  }

  @override
  Widget build(BuildContext context) {
    final strings = AppRuntimeScope.of(context).strings;
    return ListenableBuilder(
      listenable: tv,
      builder: (context, _) => Scaffold(
        appBar: AppBar(
          title: Text(tv.connected ? (tv.tvName ?? strings.tvRemote) : strings.tvConnect),
          actions: [
            if (tv.connected)
              IconButton(
                key: const Key('tv-disconnect'),
                tooltip: strings.tvDisconnect,
                onPressed: tv.disconnect,
                icon: const Icon(Icons.link_off),
              ),
          ],
        ),
        body: ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
          children: tv.connected ? _remote(strings) : _connect(strings),
        ),
      ),
    );
  }

  Widget _message(AppStrings strings) => tv.message == null
      ? const SizedBox.shrink()
      : Container(
          key: const Key('tv-message'),
          margin: const EdgeInsets.only(bottom: 12),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: EclipseColors.gold.withValues(alpha: 0.12),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Text(strings.tvMessage(tv.message!, attemptsLeft: tv.attemptsLeft)),
        );

  List<Widget> _connect(AppStrings strings) {
    final pairing = tv.phase == TvPhase.needsPairing || tv.phase == TvPhase.codeShown;
    return [
      if (tv.phase == TvPhase.connecting) const LinearProgressIndicator(),
      const SizedBox(height: 8),
      _message(strings),
      if (pairing) _pairCard(strings),
      Text(strings.tvHowTo, style: const TextStyle(color: EclipseColors.muted)),
      const SizedBox(height: 12),
      Row(children: [
        const Icon(Icons.wifi, size: 18, color: EclipseColors.muted),
        const SizedBox(width: 8),
        Expanded(
          child: Text(tv.scanning ? strings.tvSearching : 'Samsung TV',
              style: const TextStyle(fontWeight: FontWeight.w800)),
        ),
        if (tv.scanning)
          const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
        else
          TextButton(onPressed: tv.scan, child: Text(strings.tvSearchAgain)),
      ]),
      for (final f in tv.found)
        ListTile(
          key: Key('tv-found-${f.ip}'),
          leading: const Icon(Icons.tv_rounded),
          title: Text(f.name),
          subtitle: Text([if (f.model.isNotEmpty) f.model, f.ip].join(' · ')),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => tv.connectIp(f.ip),
        ),
      const SizedBox(height: 16),
      Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Expanded(
          child: TextField(
            key: const Key('tv-ip'),
            controller: ipCtl,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9.]'))],
            decoration: InputDecoration(
              labelText: strings.tvManualIp,
              hintText: '192.168.1.50',
              helperText: strings.tvManualHint,
              helperMaxLines: 2,
            ),
            onSubmitted: tv.connectIp,
          ),
        ),
        const SizedBox(width: 8),
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: FilledButton(
            key: const Key('tv-ip-connect'),
            onPressed: () => tv.connectIp(ipCtl.text),
            child: Text(strings.tvConnectIp),
          ),
        ),
      ]),
      if (tv.selfIp != null)
        Padding(
          padding: const EdgeInsets.only(top: 16),
          child: Text('iPhone: ${tv.selfIp}',
              style: const TextStyle(color: EclipseColors.muted, fontSize: 12)),
        ),
      if (tv.saved.isNotEmpty)
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton(onPressed: tv.forget, child: Text(strings.tvForget)),
        ),
    ];
  }

  Widget _pairCard(AppStrings strings) {
    final shown = tv.phase == TvPhase.codeShown;
    return Card(
      margin: const EdgeInsets.only(bottom: 16),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('${strings.tvPairTitle} · ${tv.tvName ?? ''}',
              style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w900)),
          const SizedBox(height: 6),
          Text(strings.tvPairBody, style: const TextStyle(color: EclipseColors.muted)),
          const SizedBox(height: 12),
          if (shown) ...[
            TextField(
              key: const Key('tv-code'),
              controller: codeCtl,
              autofocus: true,
              keyboardType: TextInputType.number,
              maxLength: 6,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              style: const TextStyle(fontSize: 28, letterSpacing: 8, fontWeight: FontWeight.w800),
              decoration: InputDecoration(labelText: strings.tvEnterCode, errorText: codeError),
            ),
            Row(children: [
              FilledButton(
                key: const Key('tv-pair'),
                onPressed: () async {
                  final err = await tv.confirmCode(codeCtl.text);
                  if (!mounted) return;
                  setState(() => codeError =
                      err == null ? null : strings.tvMessage(err, attemptsLeft: tv.attemptsLeft));
                  if (err == null) codeCtl.clear();
                },
                child: Text(strings.tvPair),
              ),
              const SizedBox(width: 8),
              TextButton(onPressed: tv.requestCode, child: Text(strings.tvShowCode)),
            ]),
          ] else
            FilledButton.icon(
              key: const Key('tv-show-code'),
              onPressed: tv.requestCode,
              icon: const Icon(Icons.pin_outlined),
              label: Text(strings.tvShowCode),
            ),
        ]),
      ),
    );
  }

  List<Widget> _remote(AppStrings strings) {
    final st = tv.state;
    if (st == null || !st.hasEpisode) {
      return [
        _message(strings),
        const SizedBox(height: 24),
        const Icon(Icons.tv_rounded, size: 64, color: EclipseColors.muted),
        const SizedBox(height: 12),
        Text(strings.tvNothingPlaying, textAlign: TextAlign.center),
        const SizedBox(height: 8),
        Text(strings.tvKeepsPlaying,
            textAlign: TextAlign.center,
            style: const TextStyle(color: EclipseColors.muted, fontSize: 12)),
      ];
    }
    _loadEpisodes(st.dramaId!);
    final dur = st.durationMs <= 0 ? 1 : st.durationMs;
    final pos = st.positionAt(DateTime.now());
    final frac = drag ?? (pos / dur).clamp(0.0, 1.0);
    final shownMs = drag != null ? (drag! * dur).round() : pos;
    const speeds = [0.75, 1.0, 1.25, 1.5, 2.0];
    return [
      _message(strings),
      Text(st.dramaTitle ?? '',
          key: const Key('tv-now-title'),
          style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w900)),
      Text(
        [
          if (st.episodeNumber != null) strings.episode(st.episodeNumber!),
          if ((st.episodeTitle ?? '').isNotEmpty) st.episodeTitle!,
        ].join(' · '),
        style: const TextStyle(color: EclipseColors.muted),
      ),
      const SizedBox(height: 8),
      Slider(
        key: const Key('tv-seek'),
        value: frac,
        activeColor: EclipseColors.primary,
        onChanged: (v) => setState(() => drag = v),
        onChangeEnd: (v) {
          tv.seekTo(Duration(milliseconds: (v * dur).round()));
          setState(() => drag = null);
        },
      ),
      Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
        Text(formatClock(Duration(milliseconds: shownMs))),
        Text(formatClock(Duration(milliseconds: st.durationMs))),
      ]),
      const SizedBox(height: 8),
      Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
        IconButton(
            key: const Key('tv-prev'),
            onPressed: () => tv.episode(-1),
            icon: const Icon(Icons.skip_previous_rounded, size: 32)),
        IconButton(
            key: const Key('tv-back10'),
            onPressed: () => tv.seekBy(const Duration(seconds: -10)),
            icon: const Icon(Icons.replay_10_rounded, size: 36)),
        IconButton.filled(
          key: const Key('tv-toggle'),
          onPressed: tv.togglePlay,
          iconSize: 44,
          style: IconButton.styleFrom(backgroundColor: EclipseColors.primary),
          icon: Icon(st.playing ? Icons.pause_rounded : Icons.play_arrow_rounded),
        ),
        IconButton(
            key: const Key('tv-fwd10'),
            onPressed: () => tv.seekBy(const Duration(seconds: 10)),
            icon: const Icon(Icons.forward_10_rounded, size: 36)),
        IconButton(
            key: const Key('tv-next'),
            onPressed: () => tv.episode(1),
            icon: const Icon(Icons.skip_next_rounded, size: 32)),
      ]),
      const Divider(height: 32),
      Row(children: [
        Expanded(
          child: Text('${strings.tvVolume} · ${strings.tvVolumeMode(st.volumeMode)}',
              style: const TextStyle(fontWeight: FontWeight.w800)),
        ),
        IconButton(
            key: const Key('tv-vol-down'),
            onPressed: () => tv.volume(-1),
            icon: const Icon(Icons.volume_down_rounded)),
        SizedBox(
          width: 36,
          child: Text(st.muted ? '—' : '${st.volume ?? '–'}',
              key: const Key('tv-volume'), textAlign: TextAlign.center),
        ),
        IconButton(
            key: const Key('tv-vol-up'),
            onPressed: () => tv.volume(1),
            icon: const Icon(Icons.volume_up_rounded)),
        IconButton(
            key: const Key('tv-mute'),
            onPressed: tv.mute,
            icon: Icon(st.muted ? Icons.volume_off_rounded : Icons.volume_mute_rounded)),
      ]),
      const SizedBox(height: 8),
      Text(strings.tvSpeed, style: const TextStyle(fontWeight: FontWeight.w800)),
      const SizedBox(height: 6),
      Wrap(spacing: 8, children: [
        for (final s in speeds)
          ChoiceChip(
            key: Key('tv-speed-$s'),
            label: Text('×${s.toStringAsFixed(s == s.roundToDouble() ? 0 : 2)}'),
            selected: (st.requestedRate - s).abs() < 0.01,
            onSelected: (_) => tv.speed(s),
          ),
      ]),
      if (st.rateIgnored)
        Padding(
          padding: const EdgeInsets.only(top: 6),
          child: Text(strings.tvRateIgnored('×${st.rate.toStringAsFixed(2)}'),
              style: const TextStyle(color: EclipseColors.gold, fontSize: 12)),
        ),
      if (detail != null && detail!.drama.dramaId == st.dramaId) ...[
        const Divider(height: 32),
        Text(strings.episodes, style: const TextStyle(fontWeight: FontWeight.w800)),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final e in detail!.episodes)
            ChoiceChip(
              key: Key('tv-ep-${e.episodeNumber}'),
              label: Text('${e.episodeNumber}'),
              selected: e.episodeId == st.episodeId,
              onSelected: e.ready
                  ? (_) => tv.playOnTv(TvPlayRequest(dramaId: st.dramaId!, episodeId: e.episodeId))
                  : null,
            ),
        ]),
      ],
      const SizedBox(height: 20),
      Text(strings.tvKeepsPlaying,
          style: const TextStyle(color: EclipseColors.muted, fontSize: 12)),
      if (tv.linkLabel != null)
        Text(tv.linkLabel!, style: const TextStyle(color: EclipseColors.muted, fontSize: 11)),
    ];
  }
}

/// Opens the TV screen, optionally starting [request] on the TV.
Future<void> openTvScreen(BuildContext context, {TvPlayRequest? request}) {
  final runtime = AppRuntimeScope.of(context);
  return Navigator.of(context).push(MaterialPageRoute(
    builder: (_) => AppRuntimeScope(runtime: runtime, child: TvScreen(request: request)),
  ));
}

