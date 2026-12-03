import 'dart:async';

import 'package:flutter/foundation.dart';

import '../../core/api/api_client.dart';
import '../../core/api/models.dart';

enum SubmitOutcome {
  started,
  skipped,
  duplicate,
  needsRights,
  rejected,
  failed
}

/// State machine behind the "Add Drama URL" screen: submits imports and polls
/// job status while any job is active.
class ImportController extends ChangeNotifier {
  ImportController(
    this.client, {
    this.pollInterval = const Duration(seconds: 2),
    this.onJobFinished,
  });

  final EclipseApiClient client;
  final Duration pollInterval;
  final VoidCallback? onJobFinished;

  List<ImportJob> jobs = const [];
  bool busy = false;
  String? message; // last backend/user-facing message
  String? errorCode;
  String? duplicateDramaId;
  bool _disposed = false;
  Timer? _timer;

  bool get hasActive => jobs.any((j) => j.isActive);

  Future<SubmitOutcome> submit(
    String url, {
    bool rightsConfirmed = false,
    String? rightsNote,
    String? onDuplicate,
  }) async {
    busy = true;
    message = null;
    errorCode = null;
    duplicateDramaId = null;
    _notify();
    try {
      final job = await client.createImport(
        url: url.trim(),
        rightsConfirmed: rightsConfirmed,
        rightsNote: rightsNote,
        onDuplicate: onDuplicate,
      );
      if (job == null) return SubmitOutcome.skipped;
      jobs = [job, ...jobs.where((j) => j.id != job.id)];
      _ensurePolling();
      return SubmitOutcome.started;
    } on AppApiException catch (e) {
      errorCode = e.code;
      message = e.message;
      if (e.code == 'DUPLICATE') {
        duplicateDramaId = e.details['existingDramaId'] as String?;
        return SubmitOutcome.duplicate;
      }
      if (e.code == 'NEEDS_RIGHTS_CONFIRMATION') {
        return SubmitOutcome.needsRights;
      }
      if (e.code == 'NOT_AUTHORIZED' || e.code == 'UNSUPPORTED_SOURCE') {
        return SubmitOutcome.rejected;
      }
      return SubmitOutcome.failed;
    } finally {
      busy = false;
      _notify();
    }
  }

  Future<void> refresh() async {
    try {
      final before = {for (final j in jobs) j.id: j.status};
      jobs = await client.fetchImports();
      final finishedNow = jobs.any(
        (j) =>
            !j.isActive &&
            (before[j.id]?.isNotEmpty ?? false) &&
            ImportJob.activeStatuses.contains(before[j.id]),
      );
      if (finishedNow) onJobFinished?.call();
    } on AppApiException catch (e) {
      message = e.message;
      errorCode = e.code;
    }
    _notify();
    _ensurePolling();
  }

  Future<void> retry(String id) async {
    try {
      final job = await client.retryImport(id);
      jobs = [for (final j in jobs) j.id == job.id ? job : j];
      _ensurePolling();
    } on AppApiException catch (e) {
      message = e.message;
      errorCode = e.code;
    }
    _notify();
  }

  Future<void> remove(String id) async {
    try {
      await client.deleteImport(id);
      jobs = jobs.where((j) => j.id != id).toList();
    } on AppApiException catch (e) {
      message = e.message;
    }
    _notify();
  }

  void _ensurePolling() {
    if (_disposed) return;
    _timer?.cancel();
    if (!hasActive) return;
    _timer = Timer(pollInterval, refresh);
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _timer?.cancel();
    super.dispose();
  }
}
