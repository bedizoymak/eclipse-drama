/// English + Turkish strings. `AppStrings('tr-TR')` selects Turkish.
class AppStrings {
  const AppStrings(this.locale);

  final String locale;

  bool get _tr => languageKey(locale) == 'tr';
  String _p(String en, String tr) => _tr ? tr : en;

  static String languageKey(String locale) =>
      locale.split(RegExp('[-_]')).first.toLowerCase();

  static String languageNameFor(String locale) =>
      languageKey(locale) == 'tr' ? 'Türkçe' : 'English';

  String get appTitle => 'Eclipse Drama';
  String get home => _p('Home', 'Ana Sayfa');
  String get catalog => _p('Catalog', 'Katalog');
  String get library => _p('Library', 'Kitaplık');
  String get settings => _p('Settings', 'Ayarlar');
  String get startWatching => _p('Start Watching', 'İzlemeye Başla');
  String get continueWatching => _p('Continue Watching', 'İzlemeye Devam Et');
  String get trendingNow => _p('Latest', 'Son Eklenenler');
  String get searchDrama => _p('Search drama', 'Dizi ara');
  String get noResults => _p('No dramas found', 'Dizi bulunamadı');
  String get emptyCatalog => _p(
        'Your library is empty. Add a drama URL to import one.',
        'Kitaplığın boş. İçe aktarmak için bir dizi adresi ekle.',
      );
  String get language => _p('Language', 'Dil');
  String get retry => _p('Retry', 'Tekrar Dene');
  String get serverUnavailable =>
      _p('Server unavailable', 'Sunucuya ulaşılamıyor');
  String get loading => _p('Loading Eclipse Drama', 'Eclipse Drama yükleniyor');
  String get serviceMaintenance => _p(
        'Something went wrong. Please try again.',
        'Bir sorun oluştu. Lütfen tekrar deneyin.',
      );
  String get episodeNotReady =>
      _p('This episode is being prepared.', 'Bu bölüm hazırlanıyor.');
  String get notAuthorized =>
      _p('This content is not available.', 'Bu içerik kullanılamıyor.');
  String get playbackTokenFailed => _p(
        'Playback authorization failed. Please retry.',
        'Oynatma yetkisi alınamadı. Lütfen tekrar deneyin.',
      );
  String get preparingVideo =>
      _p('Preparing video...', 'Video hazırlanıyor...');
  String get playbackFallback => _p(
        'Video playback is unavailable on this device.',
        'Bu cihazda video oynatma kullanılamıyor.',
      );
  String get episodes => _p('Episodes', 'Bölümler');
  String get playbackSpeed => _p('Playback speed', 'Oynatma hızı');
  String get subtitles => _p('Subtitles', 'Altyazı');
  String get episodeList => _p('Episode List', 'Bölüm Listesi');
  String episode(int n) => _p('Episode $n', '$n. Bölüm');
  String episodesReady(int count) => _p('$count ready', '$count bölüm hazır');
  String get favorites => _p('Favorites', 'Favoriler');
  String get watchHistory => _p('Watch History', 'İzleme Geçmişi');
  String get noFavorites => _p('No favorites yet', 'Henüz favori yok');
  String get noWatchHistory =>
      _p('No watched episodes yet', 'Henüz izlenen bölüm yok');
  String get resume => _p('Resume', 'Devam Et');

  // connect / auth
  String get connectTitle => _p('Connect to your server', 'Sunucuna bağlan');
  String get serverUrl => _p('Server URL', 'Sunucu adresi');
  String get password => _p('Password', 'Parola');
  String get connect => _p('Connect', 'Bağlan');
  String get connectFailed => _p(
        'Could not connect. Check the address and password.',
        'Bağlanılamadı. Adresi ve parolayı kontrol et.',
      );
  String get signOut => _p('Sign Out', 'Çıkış Yap');
  String get sessionExpired => _p('Session expired. Please sign in again.',
      'Oturum doldu. Tekrar giriş yap.');
  String get connectedTo => _p('Connected to', 'Bağlı sunucu');

  // import
  String get addDramaUrl => _p('Add Drama URL', 'Dizi Adresi Ekle');
  String get pasteUrl =>
      _p('Paste drama page URL', 'Dizi sayfası adresini yapıştır');
  String get importStart => _p('Import', 'İçe Aktar');
  String get importJobs => _p('Import jobs', 'İçe aktarma işleri');
  String get noImports => _p('No imports yet', 'Henüz içe aktarma yok');
  String get rightsConfirm => _p(
        'I own this content or hold a license to use it',
        'Bu içeriğin sahibiyim veya kullanım lisansım var',
      );
  String get rightsNote =>
      _p('License / ownership note', 'Lisans / sahiplik notu');
  String get rightsRequired => _p(
        'Please confirm you have the rights to this content, then submit again.',
        'Lütfen bu içerik üzerinde hakkın olduğunu onayla, sonra tekrar gönder.',
      );
  String get duplicateTitle =>
      _p('Already in your library', 'Zaten kitaplığında');
  String get duplicateBody => _p(
        'This drama seems to be imported already. Skip it or merge new episodes?',
        'Bu dizi zaten içe aktarılmış görünüyor. Atla veya yeni bölümleri birleştir?',
      );
  String get skip => _p('Skip', 'Atla');
  String get merge => _p('Merge', 'Birleştir');
  String get cancel => _p('Cancel', 'Vazgeç');
  String get retryFailed => _p('Retry failed', 'Başarısızları tekrar dene');
  String get remove => _p('Remove', 'Kaldır');
  String get openDrama => _p('Open', 'Aç');
  String get folderHint => _p(
        'Folder on your server: folder:<name>',
        'Sunucundaki klasör: folder:<ad>',
      );
  String get importSkipped =>
      _p('Skipped: already in your library', 'Atlandı: zaten kitaplığında');
  String get importQueued => _p('Import started', 'İçe aktarma başladı');
  String importStatus(String status) => switch (status) {
        'queued' => _p('Queued', 'Sırada'),
        'fetching' => _p('Fetching page', 'Sayfa alınıyor'),
        'extracting' => _p('Reading metadata', 'Bilgiler okunuyor'),
        'validating' => _p('Checking authorization', 'Yetki kontrol ediliyor'),
        'importing' => _p('Importing episodes', 'Bölümler aktarılıyor'),
        'done' => _p('Done', 'Tamamlandı'),
        'failed' => _p('Failed', 'Başarısız'),
        _ => status,
      };
}
