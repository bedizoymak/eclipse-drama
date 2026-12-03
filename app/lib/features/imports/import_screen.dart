import 'package:flutter/material.dart';

import '../../app/app_runtime.dart';
import '../../core/api/models.dart';
import '../../theme/eclipse_theme.dart';
import 'import_controller.dart';

class ImportScreen extends StatefulWidget {
  const ImportScreen({super.key});

  @override
  State<ImportScreen> createState() => _ImportScreenState();
}

class _ImportScreenState extends State<ImportScreen> {
  ImportController? controller;
  final url = TextEditingController();
  final note = TextEditingController();
  bool showRights = false;
  bool rights = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (controller == null) {
      final runtime = AppRuntimeScope.of(context);
      controller = ImportController(
        runtime.client,
        onJobFinished: runtime.refreshCatalog,
      )..refresh();
    }
  }

  @override
  void dispose() {
    controller?.dispose();
    url.dispose();
    note.dispose();
    super.dispose();
  }

  Future<void> _submit({String? onDuplicate}) async {
    final c = controller!;
    final strings = AppRuntimeScope.of(context).strings;
    final outcome = await c.submit(
      url.text,
      rightsConfirmed: rights,
      rightsNote: note.text,
      onDuplicate: onDuplicate,
    );
    if (!mounted) return;
    switch (outcome) {
      case SubmitOutcome.started:
        url.clear();
        setState(() {
          showRights = false;
          rights = false;
        });
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(strings.importQueued)));
      case SubmitOutcome.skipped:
        url.clear();
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(strings.importSkipped)));
      case SubmitOutcome.needsRights:
        setState(() => showRights = true);
      case SubmitOutcome.duplicate:
        final choice = await showDialog<String>(
          context: context,
          builder: (ctx) => AlertDialog(
            key: const Key('duplicate-dialog'),
            title: Text(strings.duplicateTitle),
            content: Text(c.message ?? strings.duplicateBody),
            actions: [
              TextButton(
                  onPressed: () => Navigator.pop(ctx),
                  child: Text(strings.cancel)),
              TextButton(
                  key: const Key('duplicate-skip'),
                  onPressed: () => Navigator.pop(ctx, 'skip'),
                  child: Text(strings.skip)),
              FilledButton(
                  key: const Key('duplicate-merge'),
                  onPressed: () => Navigator.pop(ctx, 'merge'),
                  child: Text(strings.merge)),
            ],
          ),
        );
        if (choice != null && mounted) await _submit(onDuplicate: choice);
      case SubmitOutcome.rejected:
      case SubmitOutcome.failed:
        break;
    }
  }

  @override
  Widget build(BuildContext context) {
    final runtime = AppRuntimeScope.of(context);
    final strings = runtime.strings;
    final c = controller!;
    return Scaffold(
      appBar: AppBar(title: Text(strings.addDramaUrl)),
      body: ListenableBuilder(
        listenable: c,
        builder: (context, _) {
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              TextField(
                key: const Key('import-url'),
                controller: url,
                keyboardType: TextInputType.url,
                autocorrect: false,
                decoration: InputDecoration(
                  hintText: strings.pasteUrl,
                  prefixIcon: const Icon(Icons.link),
                ),
              ),
              const SizedBox(height: 6),
              Text(strings.folderHint,
                  key: const Key('import-folder-hint'),
                  style: const TextStyle(
                      color: EclipseColors.muted, fontSize: 12)),
              if (showRights) ...[
                const SizedBox(height: 10),
                Text(strings.rightsRequired,
                    style: const TextStyle(color: EclipseColors.gold)),
                CheckboxListTile(
                  key: const Key('import-rights'),
                  value: rights,
                  onChanged: (v) => setState(() => rights = v ?? false),
                  title: Text(strings.rightsConfirm),
                  contentPadding: EdgeInsets.zero,
                  controlAffinity: ListTileControlAffinity.leading,
                ),
                TextField(
                  key: const Key('import-note'),
                  controller: note,
                  decoration: InputDecoration(hintText: strings.rightsNote),
                ),
              ],
              const SizedBox(height: 12),
              FilledButton.icon(
                key: const Key('import-submit'),
                onPressed: c.busy ? null : _submit,
                icon: c.busy
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2))
                    : const Icon(Icons.download_rounded),
                label: Text(strings.importStart),
              ),
              if (c.message != null && c.errorCode != 'DUPLICATE')
                Padding(
                  padding: const EdgeInsets.only(top: 10),
                  child: Text(c.message!,
                      key: const Key('import-message'),
                      style: const TextStyle(color: Colors.redAccent)),
                ),
              const SizedBox(height: 22),
              Text(strings.importJobs,
                  style: const TextStyle(
                      fontSize: 17, fontWeight: FontWeight.w900)),
              const SizedBox(height: 8),
              if (c.jobs.isEmpty)
                Text(strings.noImports,
                    style: const TextStyle(color: EclipseColors.muted)),
              for (final job in c.jobs) _JobCard(job: job, controller: c),
            ],
          );
        },
      ),
    );
  }
}

class _JobCard extends StatelessWidget {
  const _JobCard({required this.job, required this.controller});

  final ImportJob job;
  final ImportController controller;

  @override
  Widget build(BuildContext context) {
    final strings = AppRuntimeScope.of(context).strings;
    final failedEpisodes = job.episodes.where((e) => e.failed).toList();
    return Card(
      key: Key('job-${job.id}'),
      color: EclipseColors.surface,
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(job.title.isEmpty ? job.url : job.title,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontWeight: FontWeight.w800)),
            const SizedBox(height: 4),
            Text(
              '${strings.importStatus(job.status)}'
              '${job.total > 0 ? ' · ${job.done}/${job.total}' : ''}',
              key: Key('job-status-${job.id}'),
              style: TextStyle(
                color: job.isFailed ? Colors.redAccent : EclipseColors.gold,
              ),
            ),
            if (job.isActive) ...[
              const SizedBox(height: 8),
              LinearProgressIndicator(
                value: job.total > 0 ? job.done / job.total : null,
              ),
            ],
            if (job.error != null)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text(job.error!,
                    style:
                        const TextStyle(color: Colors.redAccent, fontSize: 12)),
              ),
            for (final e in failedEpisodes)
              Text('#${e.number}: ${e.error ?? strings.importStatus('failed')}',
                  style:
                      const TextStyle(color: Colors.redAccent, fontSize: 12)),
            const SizedBox(height: 6),
            Row(
              children: [
                if (job.isFailed || job.hasFailedEpisodes)
                  TextButton(
                    key: Key('job-retry-${job.id}'),
                    onPressed: () => controller.retry(job.id),
                    child: Text(strings.retryFailed),
                  ),
                const Spacer(),
                IconButton(
                  tooltip: strings.remove,
                  onPressed: () => controller.remove(job.id),
                  icon: const Icon(Icons.delete_outline, size: 20),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
