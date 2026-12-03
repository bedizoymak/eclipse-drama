import 'package:eclipse_drama/core/i18n/app_strings.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('every user-facing string has a distinct Turkish translation', () {
    const en = AppStrings('en-US');
    const tr = AppStrings('tr-TR');
    final pairs = <String, List<String>>{
      'home': [en.home, tr.home],
      'catalog': [en.catalog, tr.catalog],
      'library': [en.library, tr.library],
      'settings': [en.settings, tr.settings],
      'startWatching': [en.startWatching, tr.startWatching],
      'continueWatching': [en.continueWatching, tr.continueWatching],
      'searchDrama': [en.searchDrama, tr.searchDrama],
      'emptyCatalog': [en.emptyCatalog, tr.emptyCatalog],
      'connectTitle': [en.connectTitle, tr.connectTitle],
      'serverUrl': [en.serverUrl, tr.serverUrl],
      'password': [en.password, tr.password],
      'connect': [en.connect, tr.connect],
      'connectFailed': [en.connectFailed, tr.connectFailed],
      'signOut': [en.signOut, tr.signOut],
      'sessionExpired': [en.sessionExpired, tr.sessionExpired],
      'addDramaUrl': [en.addDramaUrl, tr.addDramaUrl],
      'pasteUrl': [en.pasteUrl, tr.pasteUrl],
      'importStart': [en.importStart, tr.importStart],
      'importJobs': [en.importJobs, tr.importJobs],
      'rightsConfirm': [en.rightsConfirm, tr.rightsConfirm],
      'rightsRequired': [en.rightsRequired, tr.rightsRequired],
      'duplicateTitle': [en.duplicateTitle, tr.duplicateTitle],
      'skip': [en.skip, tr.skip],
      'merge': [en.merge, tr.merge],
      'retryFailed': [en.retryFailed, tr.retryFailed],
      'status importing': [en.importStatus('importing'), tr.importStatus('importing')],
      'status failed': [en.importStatus('failed'), tr.importStatus('failed')],
      'folderHint': [en.folderHint, tr.folderHint],
      'importSkipped': [en.importSkipped, tr.importSkipped],
      'episode': [en.episode(3), tr.episode(3)],
    };
    pairs.forEach((k, v) {
      expect(v[0], isNotEmpty, reason: k);
      expect(v[1], isNot(v[0]), reason: 'missing Turkish for $k');
    });
  });

  test('no monetization wording remains', () {
    const en = AppStrings('en-US');
    final all = [en.startWatching, en.emptyCatalog, en.rightsConfirm, en.serviceMaintenance].join(' ').toLowerCase();
    expect(all.contains('coin'), isFalse);
  });
}
