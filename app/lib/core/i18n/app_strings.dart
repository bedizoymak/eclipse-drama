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

  String get appTitle => 'Eclipse Stream';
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
  String get loading => _p('Loading Eclipse Stream', 'Eclipse Stream yükleniyor');
  String get serviceMaintenance => _p(
        'Something went wrong. Please try again.',
        'Bir sorun oluştu. Lütfen tekrar deneyin.',
      );
  String get episodeNotReady =>
      _p('This episode is currently unavailable.', 'Bu bölüm şu anda izlenemiyor.');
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
  String get skipForward10 => _p('Forward 10 seconds', '10 saniye ileri');
  String get skipForward10Short => _p('+10 s', '+10 sn');
  String episode(int n) => _p('Episode $n', '$n. Bölüm');
  String episodesReady(int count) => count == 0
      ? _p('Playback unavailable', 'Şu anda izlenemiyor')
      : _p('$count ready', '$count bölüm hazır');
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

  // TV remote (Samsung TV app over the same Wi-Fi)
  String get playOnTv => _p('Play on TV', 'TV\'de oynat');
  String get tvRemote => _p('TV remote', 'TV kumandası');
  String get tvConnect => _p('Connect to TV', 'TV\'ye bağlan');
  String get tvSearching => _p('Searching this Wi-Fi…', 'Bu Wi-Fi ağında aranıyor…');
  String get tvSearchAgain => _p('Search again', 'Yeniden ara');
  String get tvHowTo => _p(
        'Open Eclipse Stream on the Samsung TV. The phone and the TV must be on the same Wi-Fi.',
        'Samsung TV\'de Eclipse Stream uygulamasını açın. Telefon ile TV aynı Wi-Fi ağında olmalı.',
      );
  String get tvManualIp => _p('TV IP address', 'TV IP adresi');
  String get tvManualHint => _p(
        'Shown on the TV under Settings → TV IP address',
        'TV\'de Ayarlar → "Bu TV\'nin IP adresi" satırında yazar',
      );
  String get tvConnectIp => _p('Connect', 'Bağlan');
  String get tvPairTitle => _p('Pair with the TV', 'TV ile eşleştir');
  String get tvPairBody => _p(
        'For security the TV accepts commands only from paired phones. Show a code on the TV, then enter it here.',
        'Güvenlik için TV yalnızca eşleşmiş telefonlardan komut alır. TV\'de bir kod gösterin ve burada girin.',
      );
  String get tvShowCode => _p('Show code on TV', 'TV\'de kod göster');
  String get tvEnterCode => _p('Code shown on the TV', 'TV\'de görünen kod');
  String get tvPair => _p('Pair', 'Eşleştir');
  String get tvDisconnect => _p('Disconnect', 'Bağlantıyı kes');
  String get tvForget => _p('Forget paired TVs', 'Eşleşmiş TV\'leri unut');
  String get tvNothingPlaying =>
      _p('Nothing is playing on the TV.', 'TV\'de şu an bir şey oynatılmıyor.');
  String get tvVolume => _p('Volume', 'Ses');
  String get tvSpeed => _p('Speed', 'Hız');
  String get tvKeepsPlaying => _p(
        'The TV streams on its own: it keeps playing if this phone locks or leaves Wi-Fi.',
        'TV yayını kendisi alır: bu telefon kilitlense veya Wi-Fi\'dan çıksa da oynatma sürer.',
      );
  String tvRateIgnored(String r) => _p(
        'The TV player reports $r: it did not apply this speed.',
        'TV oynatıcısı $r bildiriyor: bu hızı uygulamadı.',
      );
  String tvVolumeMode(String mode) => mode == 'tv'
      ? _p('TV volume', 'TV sesi')
      : _p('Player volume', 'Oynatıcı sesi');
  String tvMessage(String code, {int? attemptsLeft}) => switch (code) {
        'no_wifi' => _p('Connect the phone to Wi-Fi first.', 'Önce telefonu Wi-Fi\'a bağlayın.'),
        'no_tv' => _p(
            'No Samsung TV found. Check that the TV is on and on the same Wi-Fi, or enter its IP address. If iOS asked for Local Network access, allow it (Settings → Eclipse Stream → Local Network).',
            'Samsung TV bulunamadı. TV açık ve aynı Wi-Fi\'da mı kontrol edin ya da IP adresini girin. iOS Yerel Ağ izni sorduysa izin verin (Ayarlar → Eclipse Stream → Yerel Ağ).'),
        'msf_failed' => _p(
            'Could not reach the TV\'s Smart View service. Is Eclipse Stream open on the TV? If so, choose "Search the network for a phone" in the TV app\'s Settings; the TV will connect to this phone itself.',
            'TV\'nin Smart View servisine ulaşılamadı. Eclipse Stream TV\'de açık mı? Açıksa TV uygulamasında Ayarlar → "Ağda telefon ara"yı seçin; TV bu telefona kendisi bağlanır.'),
        'no_answer' => _p('The TV found, but Eclipse Stream did not answer. Open the app on the TV.',
            'TV bulundu ama Eclipse Stream yanıt vermedi. Uygulamayı TV\'de açın.'),
        'closed' => _p('Connection to the TV closed. The TV keeps playing.',
            'TV bağlantısı kapandı. TV\'de oynatma sürüyor.'),
        'bad_ip' => _p('Enter an address like 192.168.1.50.', '192.168.1.50 gibi bir adres girin.'),
        'tv_login' => _p('Sign in on the TV first.', 'Önce TV\'de oturum açın.'),
        'episode_not_ready' => episodeNotReady,
        'not_found' => notAuthorized,
        'no_player' => _p('Start an episode on the TV first.', 'Önce TV\'de bir bölüm başlatın.'),
        'code' => _p('Wrong code. ${attemptsLeft ?? ''} tries left.', 'Kod yanlış. ${attemptsLeft ?? ''} deneme hakkı kaldı.'),
        'locked' => _p('Too many wrong codes. Show a new code on the TV.', 'Çok fazla yanlış kod. TV\'de yeni kod gösterin.'),
        'expired' => _p('The code expired. Show a new code on the TV.', 'Kodun süresi doldu. TV\'de yeni kod gösterin.'),
        'superseded' => _p('Another phone asked for a code.', 'Başka bir telefon kod istedi.'),
        'slow_down' => _p('Wait a few seconds and try again.', 'Birkaç saniye bekleyip tekrar deneyin.'),
        'timeout' => _p('The TV did not answer in time.', 'TV zamanında yanıt vermedi.'),
        'unauthorized' => _p('This phone is not paired with the TV.', 'Bu telefon TV ile eşleşmemiş.'),
        _ => serviceMaintenance,
      };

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
