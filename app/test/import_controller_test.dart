import 'package:eclipse_drama/core/api/api_client.dart';
import 'package:eclipse_drama/features/imports/import_controller.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fakes.dart';

Map<String, dynamic> job(String status, {int done = 0, int total = 3, List<Map<String, dynamic>>? eps}) => {
      'id': 'j1',
      'url': 'http://x/y',
      'status': status,
      'progress': {'done': done, 'total': total},
      'title': 'Sample',
      'episodes': eps ?? [],
    };

EclipseApiClient clientFor(Handler h) =>
    EclipseApiClient(baseUri: Uri.parse('http://s'), token: 't', transport: FakeTransport(h));

void main() {
  test('submit -> started; polls until done then stops', () async {
    var polls = 0;
    var finished = 0;
    final c = ImportController(
      clientFor((r) {
        if (r.method == 'POST') return json(202, {'job': job('queued')});
        polls++;
        return json(200, {'items': [polls < 3 ? job('importing', done: polls) : job('done', done: 3)]});
      }),
      pollInterval: const Duration(milliseconds: 10),
      onJobFinished: () => finished++,
    );
    expect(await c.submit('http://x/y'), SubmitOutcome.started);
    expect(c.jobs.single.status, 'queued');
    await Future<void>.delayed(const Duration(milliseconds: 200));
    expect(c.jobs.single.status, 'done');
    expect(c.hasActive, isFalse);
    final seen = polls;
    await Future<void>.delayed(const Duration(milliseconds: 60));
    expect(polls, seen, reason: 'polling stops once no job is active');
    expect(finished, 1);
    c.dispose();
  });

  test('duplicate, needs-rights and rejected outcomes carry backend message', () async {
    Map<String, dynamic> err(String code, String msg, [Map<String, dynamic> extra = const {}]) =>
        {'error': {'code': code, 'message': msg, ...extra}};
    var mode = 'dup';
    final c = ImportController(clientFor((r) {
      return switch (mode) {
        'dup' => json(409, err('DUPLICATE', 'Already imported', {'existingDramaId': 'd9'})),
        'rights' => json(422, err('NEEDS_RIGHTS_CONFIRMATION', 'Confirm rights')),
        _ => json(422, err('NOT_AUTHORIZED', 'Protected stream (DRM)')),
      };
    }));
    expect(await c.submit('u'), SubmitOutcome.duplicate);
    expect(c.duplicateDramaId, 'd9');
    mode = 'rights';
    expect(await c.submit('u'), SubmitOutcome.needsRights);
    mode = 'rej';
    expect(await c.submit('u'), SubmitOutcome.rejected);
    expect(c.message, 'Protected stream (DRM)');
    c.dispose();
  });

  test('duplicate resubmitted with skip yields skipped (200 without job)', () async {
    final c = ImportController(clientFor((r) => json(200, {'skipped': true, 'dramaId': 'd1'})));
    expect(await c.submit('folder:X', onDuplicate: 'skip'), SubmitOutcome.skipped);
    expect(c.jobs, isEmpty);
    c.dispose();
  });

  test('retry replaces job; failed episodes are surfaced', () async {
    final failed = job('failed', done: 1, eps: [
      {'number': 1, 'title': 'E1', 'status': 'done'},
      {'number': 2, 'title': 'E2', 'status': 'failed', 'error': 'timeout'},
    ]);
    final c = ImportController(
      clientFor((r) {
        if (r.path.endsWith('/retry')) return json(200, {'job': job('queued')});
        return json(200, {'items': [failed]});
      }),
      pollInterval: const Duration(hours: 1),
    );
    await c.refresh();
    expect(c.jobs.single.hasFailedEpisodes, isTrue);
    expect(c.jobs.single.episodes[1].error, 'timeout');
    await c.retry('j1');
    expect(c.jobs.single.status, 'queued');
    c.dispose();
  });

  test('createImport sends rights fields and onDuplicate', () async {
    final t = FakeTransport((r) => json(202, {'job': job('queued')}));
    final api = EclipseApiClient(baseUri: Uri.parse('http://s'), token: 't', transport: t);
    await api.createImport(url: 'http://x', rightsConfirmed: true, rightsNote: 'mine', onDuplicate: 'merge');
    expect(t.requests.single.body, {'url': 'http://x', 'rightsConfirmed': true, 'rightsNote': 'mine', 'onDuplicate': 'merge'});
  });
}
