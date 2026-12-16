# Eclipse Drama — CarPlay video uygulaması

Eclipse Drama, Apple'ın resmî **CarPlay Video** kategorisini kullanır (iOS 27+).
Ekran yansıtma, AirPlay düğmesi, yalnızca ses modu ya da albüm kapağı kare
hilesi yoktur; özel (private) API da kullanılmaz. Uygulama CarPlay ana ekranında
kendi simgesiyle görünür, kendi CarPlay arayüzüyle açılır. Araç park hâlindeyken
bölümler CarPlay'in sistem video oynatıcısında tam ekran oynar.

## Mimari

| Dosya (`app/ios/Runner/CarPlay/`) | Görev |
|---|---|
| `CarPlaySceneDelegate.swift` | CarPlay sahnesinin giriş noktası (`CPTemplateApplicationScene`) |
| `CarPlayManager.swift` | Bağlantı, oturum, sekmeler, gezinme, uyarılar, aracın video desteği |
| `CarPlayHomeController.swift` | Ana Sayfa: İzlemeye Devam Et, Favoriler, Yeni, Tüm Diziler |
| `CarPlayCategoryController.swift` | Kategoriler (dizi etiketleri) |
| `CarPlayDramaDetailController.swift` | Dizi sayfası: poster/özet başlığı, sezonlar ve bölümler |
| `CarPlayEpisodeController.swift` | Oynatılabilir satırlar, `CPPlaybackConfiguration`, ilerleme çubukları |
| `CarPlayPlaybackManager.swift` | Sıra, önceki/sonraki, devam etme, imzalı URL yenileme, geçmiş senkronu, direksiyon/düğme komutları |
| `CarPlayVideoPlayer.swift` | AirPlay video akışını destekleyen `AVPlayer` |
| `CarPlayCatalog.swift` | Sunucu API'si (`/catalog`, `/dramas/:id`, `/play`, `/favorites`, `/history`) |
| `CarPlayImageLoader.swift` | Afiş ve kapak görselleri, ekran ölçeğine göre boyutlandırma |
| `CarPlayConfiguration.swift` | Sabitler, ortak oturum (Keychain), TR/EN metinler |

- **Oturum:** iPhone uygulamasının `flutter_secure_storage` ile Keychain'e yazdığı
  sunucu adresi ve token okunur. Ayrı giriş yoktur. iPhone'da çıkış yapılırsa
  CarPlay "Giriş gerekli" gösterir.
- **İzleme geçmişi:** iPhone ile aynı `PUT /history` ucu, 5 saniyede bir kaydedilir.
  Devam etme kuralı aynıdır (1,5 sn'den sonra, bitişe 3 sn kalana kadar).
- **Telefonla uyum:** CarPlay'de oynatma başlayınca telefondaki oynatıcı durur
  (`eclipse_drama/carplay` kanalı). CarPlay'in kaydettiği ilerleme telefondaki
  "İzlemeye Devam Et" listesine anında yansır.
- **Oynatma:** Her oynatılabilir satırda `preferredPresentation = .video` olan bir
  `CPPlaybackConfiguration` bulunur. Satıra dokunulduğunda CarPlay sistem video
  oynatıcısını açar. Araç hareket hâlindeyse sistem otomatik olarak yalnızca ses
  oynatır, park edilince görüntü geri gelir.
- **Kumandalar:** Dokunmatik ekran, döner düğme/touchpad ve direksiyon tuşları
  sistem şablonları ile `MPRemoteCommandCenter` üzerinden çalışır: oynat, duraklat,
  ileri/geri sarma, ±10 sn, önceki ve sonraki bölüm.
- **Ekran boyutları:** Yalnızca Apple şablonları kullanılır. Görseller aracın
  `displayScale` değerine ve şablonun izin verdiği en büyük boyuta göre hazırlanır.
  Liste ve bölüm sınırlarına (`maximumItemCount`, `maximumSectionCount`) uyulur.

## Entitlement durumu

| Dosya | Ne zaman kullanılır |
|---|---|
| `Runner/Runner.entitlements` | Varsayılan (boş). Apple onayı gelene kadar TestFlight imzalaması bozulmasın diye boş kalır. |
| `Runner/RunnerCarPlay.entitlements` | `com.apple.developer.carplay-video`. Apple onayından sonra Release derlemesinde ve simülatör testinde kullanılır. |
| `Runner/RunnerCarPlaySimAudio.entitlements` | **Yalnızca simülatör testi.** Simülatör video uygulamalarını gizlerse aynı ekranları görmek içindir. |

Entitlement dosyaya yazıldı diye izin verilmiş olmaz. Apple onaylamadan
imzalı bir derlemeye eklenirse provisioning profile ile eşleşmez ve
derleme/yükleme başarısız olur. Bu yüzden Codemagic'te `CARPLAY_ENTITLEMENT_GRANTED`
değişkeni varsayılan olarak `false`'tur.

**Başvuru:** 2026-12-16'da Apple'ın resmî CarPlay formuyla (App Type: Video) gönderildi,
CarPlay Entitlement Addendum Bediz'in onayıyla kabul edildi. Request ID: `GL93N9R24Z`.
Başvuru anında App ID'de CarPlay Video yetkisi yoktu (yalnızca In-App Purchase açıktı).
**Onay:** 2026-12-16'da Apple Developer e-postası: "The entitlement for CarPlay Video has
been assigned to your account". Portalda App ID'de CarPlay Video yetkisi görüldü ve açıldı
(CarPlay Video + In-App Purchase). Geçersizleşen eski App Store profili silindi; yeni profili
Codemagic oluşturur. `CARPLAY_ENTITLEMENT_GRANTED` artık `true`.

`ios-testflight-internal` iş akışındaki **Verify the signed IPA entitlements (CarPlay)**
adımı, dışa aktarılan IPA'nın imzasını ve gömülü profilini okur. Bayrak `true` iken
ikisinden birinde `com.apple.developer.carplay-video` yoksa yüklemeden önce durur.

## Apple Developer hesabında yapılacaklar (Bediz)

1. https://developer.apple.com/carplay adresinde **Request a CarPlay entitlement**
   formunu doldurun (Account Holder ya da Admin olarak).
   - Kategori: **Video**
   - Uygulama: Eclipse Drama, Bundle ID `com.eclipsemuhendislik.drama`
   - **CarPlay Entitlement Addendum** sözleşmesini kabul edin.
2. Onay e-postası geldikten sonra: Certificates, Identifiers & Profiles → Identifiers →
   `com.eclipsemuhendislik.drama` → Capabilities bölümünde (gerekirse
   *Additional Capabilities* sekmesinde) **CarPlay Video** açılır → Save.
3. Eski App Store provisioning profile'ı geçersiz olur. Codemagic yeni profili
   `fetch-signing-files --create` ile kendisi oluşturur.
4. Codemagic'te `ios-testflight-internal` iş akışı
   `CARPLAY_ENTITLEMENT_GRANTED=true` ile başlatılır (TestFlight yüklemesi için
   Bediz'in onayı gerekir).

Başvuru formu için örnek açıklama:

> Eclipse Drama is a video streaming app for short drama series. Its primary
> purpose is video playback. In CarPlay it offers a template-based browsing
> experience (Continue Watching, categories, series, seasons and episodes) and
> plays episodes through the CarPlay system video player via AirPlay video
> streaming, using CPPlaybackConfiguration with video presentation. Video is
> shown only when the vehicle permits it (parked); otherwise the system plays
> audio only. Watch progress is synchronized with the iPhone app.

## CarPlay simülatöründe test

### Codemagic (Mac gerekmez)

`ios-carplay-simulator` iş akışı imza ve yükleme yapmaz. Sırasıyla:

1. `flutter analyze` ve `flutter test` çalıştırır.
2. Uygulamayı CarPlay entitlement'ı ile simülatör için derler.
3. iPhone simülatörünü açar, CarPlay ekranını gösterir ve ekran görüntülerini
   `carplay-screens/` klasörüne kaydeder.

Gerçek içerik görmek için iş akışını başlatırken `ECLIPSE_CARPLAY_SERVER` ve
`ECLIPSE_CARPLAY_TOKEN` girilebilir (yalnızca Debug derlemesinde okunur).
Simülatör video uygulamalarını gizlerse
`CARPLAY_SIM_ENTITLEMENTS=Runner/RunnerCarPlaySimAudio.entitlements` ile
tekrar çalıştırılır.

### Mac ile elle

1. Xcode 27 (iOS 27 SDK) ile `app/ios/Runner.xcworkspace` açılır.
2. Simülatörde çalıştırmak için Runner target → Build Settings →
   `CODE_SIGN_ENTITLEMENTS = Runner/RunnerCarPlay.entitlements` ayarlanır.
3. Simulator → I/O → External Displays → **CarPlay**.
4. CarPlay ana ekranında **Eclipse Drama** simgesine dokunulur.
5. Gerçek iPhone ile test için *Additional Tools for Xcode* içindeki
   **CarPlay Simulator** (macOS) kullanılır. iPhone USB ile bağlanır ve uygulama
   onaylı entitlement'lı profille yüklenmiş olmalıdır.

## Araçta test listesi

- [ ] iPhone iOS 27 veya üstünde, TestFlight derlemesi onaylı entitlement ile imzalı
- [ ] Araç CarPlay'de video desteği sunuyor ("video in car")
- [ ] Kablolu ve kablosuz CarPlay'de Eclipse Drama simgesi ana ekranda görünüyor
- [ ] Simgeye dokununca, iPhone'a dokunmadan uygulama açılıyor
- [ ] iPhone'da çıkış yapılmışken "Giriş gerekli" görünüyor; giriş yapıp "Tekrar Dene"ye basınca içerik geliyor
- [ ] Ana Sayfa: İzlemeye Devam Et, Favoriler, Yeni ve Tüm Diziler doğru; afişler net
- [ ] Kategoriler → kategori → dizi açılıyor
- [ ] Dizi sayfası: poster, özet, Devam Et/Oynat; sezonlar ve bölümler doğru
- [ ] Park hâlinde: bölüm tam ekran oynuyor
- [ ] Sürüşe geçince görüntü kapanıp ses devam ediyor; park edince görüntü geri geliyor
- [ ] Oynat/duraklat, ileri/geri sarma, ±10 sn, önceki/sonraki bölüm dokunmatikte çalışıyor
- [ ] Aynı işlemler döner düğme/touchpad ve direksiyon tuşlarıyla çalışıyor
- [ ] Bölüm bitince sonraki bölüm başlıyor
- [ ] CarPlay'de izlenen konum iPhone'da "İzlemeye Devam Et"te görünüyor, tersi de geçerli
- [ ] CarPlay'de oynatma başlayınca telefondaki oynatıcı duruyor
- [ ] Uzun duraklatmadan sonra oynatma kaldığı yerden devam ediyor (imzalı URL yenileniyor)
- [ ] CarPlay bağlantısı kesilince konum kaydediliyor ve oynatma duruyor
- [ ] Farklı ekran boyutlarında (geniş, dikey, küçük) yerleşim bozulmuyor
- [ ] Türkçe ve İngilizce metinler iPhone uygulamasındaki dil ayarını izliyor
- [ ] iPhone uygulamasının mevcut özelliklerinde bozulma yok

## Sınırlamalar

- **Apple onayı şarttır.** `com.apple.developer.carplay-video` entitlement'ını Apple
  verir. Onay olmadan uygulama CarPlay'de hiçbir araçta görünmez.
- **iOS 27 ve video destekli araç gerekir.** Video uygulamaları, video oynatmayı
  desteklemeyen araçlarda gizlenir. Video destekli araçların sayısı şimdilik
  sınırlı olabilir; destek otomobil üreticisine bağlıdır.
- **Sürüş sırasında görüntü yoktur.** Bu bir Apple kuralıdır: sistem
  araç hareket ederken yalnızca sesi oynatır.
- **Altyazılar:** Sistem oynatıcısı yalnızca akışın içindeki altyazı ve ses
  izlerini gösterir. iPhone'daki ayrı yüklenen VTT altyazılar CarPlay'de görünmez.
  Gerekirse HLS içine gömülmeleri gerekir.
- **Diğer kategorilerle birleştirilemez.** Uygulama tek bir CarPlay kategorisinde
  (Video) olabilir.
- **APTV'nin eski CarPlay video çözümü** açık kaynak değildir. İncelenen referans
  depolardaki teknikler (özel API, TrollStore, albüm kapağı kare pompalama)
  TestFlight/App Store ile uyumlu değildir ve bu projede kullanılmamıştır.
