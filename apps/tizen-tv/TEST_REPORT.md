# Eclipse Drama TV — Test Raporu

Tarih: 2026-12-05 · Hedef: Samsung QE55S90HAEXTK (2026, Tizen 10.0, Chromium M130 — [Samsung Web Engine Specifications](https://developer.samsung.com/smarttv/develop/specifications/web-engine-specifications.html))

**Dürüstlük notu:** Fiziksel TV testi YAPILMADI. Aşağıdaki PASS'ler gerçek bir yerel backend + derlenmiş `dist/` + masaüstü Chrome (1920x1080, yalnızca uzaktan kumanda tuş olaylarıyla sürülerek) üzerindedir. Tizen emülatörü kurulamadı (aşağıya bakın). Chrome ≠ TV donanımı: codec/bellek/AVPlay davranışı TV'de ayrıca doğrulanmalıdır.

## Özet
- Birim testleri (vitest): **11/11 PASS** (`npm test`)
- E2E (gerçek backend, gerçek Chrome, `node test/e2e-ui.mjs`): **41/41 PASS**
- Fiziksel TV / emülatör / AVPlay / uzun süreli oynatma: **NOT RUN / PENDING-PHYSICAL-TV**

## E2E sonuçları (otomatik, kanıtlı)
| Sonuç | Test | Kanıt |
|---|---|---|
| PASS | Login screen shown when no token |  |
| PASS | Wrong password rejected with Turkish message |  |
| PASS | Login OK -> home with content loaded | cards=1 |
| PASS | Token stored in localStorage only |  |
| PASS | Initial focus on a card | n-test-dizisi-8cnp |
| PASS | Hero follows focus (title shown) | Test Dizisi |
| PASS | Up from row reaches tab bar | tab-home |
| PASS | Right moves along tabs | tab-search |
| PASS | Search screen opened via OK |  |
| PASS | Down from tabs enters keyboard | kI |
| PASS | Typed "TEST" using remote keys only | test |
| PASS | Search finds series (Turkish-folded local filter) |  |
| PASS | Right from keyboard reaches results | s-test-dizisi-8cnp |
| PASS | OK on result opens detail |  |
| PASS | Detail shows 3 episodes |  |
| PASS | Back from detail returns to search |  |
| PASS | Focus restored after returning (result card) | s-test-dizisi-8cnp |
| PASS | Detail: right moves Play -> Favori | fav |
| PASS | Favorite stored on backend |  |
| PASS | Focus on Play button |  |
| PASS | Playback starts (HTML5 video, H.264/AAC) | {"t":2.144903,"paused":false,"w":720,"h":1280,"rs":4,"src":true,"err":null} |
| PASS | Vertical video preserved: 720x1280 not stretched |  |
| PASS | Rendered picture aspect = source aspect (centered, contain) | {"rw":607.5,"rh":1080,"ratio":0.5625,"ar":0.5625} |
| PASS | Turkish subtitle rendered (ÇĞİÖŞÜ) | Bölüm 1 — altyazı 1: ÇĞİÖŞÜ çğıöşü |
| PASS | Subtitle font large (>=48px @1080p) | 52px |
| PASS | Subtitle sync: cue index matches playback time (4s cues, ±0.3s) | [[2.8,1],[3.3,0],[3.7,0],[4.2,2],[4.7,2],[5.1,2]] |
| PASS | OK pauses |  |
| PASS | Tizen MediaPlayPause (10252) resumes |  |
| PASS | Right seeks +10s | 5.5 -> 13.5 |
| PASS | Rewind key (412) seeks back | 13.5 -> 0.3 |
| PASS | Green key toggles pure-black background (persisted) |  |
| PASS | Progress synced to backend while playing | {"dramaId":"test-dizisi-8cnp","dramaTitle":"Test Dizisi","episodeId":"test-dizisi-8cnp_e1","episodeTitle":"Bol |
| PASS | Auto-advance to episode 2 on end | Test Dizisi · 2. Bölüm |
| PASS | Episode 2 playing (preloaded URL used) | {"t":3.304581,"paused":false,"w":720,"h":1280,"rs":4,"src":true,"err":null} |
| PASS | Cross-device: second client sees progress on ep 2 | {"dramaId":"test-dizisi-8cnp","dramaTitle":"Test Dizisi","episodeId":"test-dizisi-8cnp_e2","episodeTitle":"Bol |
| PASS | Network interruption (offline 3s) recovers playback | {"t":12.317418,"paused":false,"w":720,"h":1280,"rs":4,"src":true,"err":null} |
| PASS | Back from player returns to detail |  |
| PASS | App restart restores session + screen (detail) | detail |
| PASS | Home shows "Devam Et" row from synced history | Devam Et,Yeni Eklenenler,Favorilerim |
| PASS | JS heap after session (MB, informational) | 6 MB |
| PASS | No uncaught page errors |  |

## Birim testleri
Spatial navigation (sağ/sol/yukarı/aşağı, kenar, ızgara simetrisi, klavye U/Ü↔5 regresyonu), WebVTT ayrıştırma (Türkçe karakter, etiket temizleme, zamanla cue bulma), sunucu URL doğrulaması (HTTPS zorunlu, yalnız LAN/localhost http), API retry/401.

## Bulunan ve düzeltilen hata
E2E, spatial-nav'da gerçek bir hata yakaladı: ekran klavyesinde bir alt satırdaki neredeyse hizalı tuş "yan" hedef sayılıyordu (Ü ← → 5). Aday artık yön kenarının ötesinde olmak zorunda; regresyon testi eklendi.

## Backend / altyazı doğrulaması
- Backend altyazıyı zaten destekliyor (`episodes[].subtitles`: WebVTT, `lang`, imzalı URL; AI pipeline + manuel yükleme). **Backend'e değişiklik yapılmadı, prod'a deploy yok.**
- Çapraz cihaz: `PUT/GET /history` iOS ile aynı endpoint; test, ikinci bir istemcinin (bağımsız HTTP) TV'nin yazdığı ilerlemeyi gördüğünü doğruladı.
- Gerçek TR AI altyazı kalitesi/senkronu gerçek içerikte denenmedi (test VTT'si 4 sn'lik sentetik cue'lar; cue-zaman eşleşmesi doğrulandı).

## Madde madde durum
| Madde | Durum |
|---|---|
| Auth (yanlış/doğru parola, token localStorage) | PASS |
| API bağlantısı, içerik yükleme | PASS |
| Uzaktan kumanda gezinme (tab/satır/klavye/detay/geri/odak geri yükleme) | PASS (Chrome'da) |
| Video oynatma (H.264/AAC, dikey 720x1280, contain, ortalı) | PASS (Chrome) · PENDING-PHYSICAL-TV |
| Bulanık / saf siyah arka plan (kalıcı) | PASS (ayar kalıcılığı; görsel TV'de doğrulanmadı) |
| Türkçe altyazı senkronu, büyük punto | PASS (sentetik VTT) |
| Otomatik sonraki bölüm + sonraki URL ön yükleme | PASS |
| İzleme geçmişi çapraz cihaz | PASS |
| Ağ kesintisi (3 sn çevrimdışı) toparlanma | PASS (Chrome offline emülasyonu) |
| Uygulama yeniden başlatma (durum geri yükleme) | PASS |
| Bellek: JS heap ~6 MB oturum sonu | PASS (Chrome; TV'de ölçülmedi) |
| Medya tuşları (Tizen keyCode 415/19/10252/417/412/413, renkli tuşlar) | PASS (keyCode olaylarıyla simüle) · `tizen.tvinputdevice.registerKey` gerçek TV'de PENDING-PHYSICAL-TV |
| Tizen geri tuşu 10009 / kök ekranda `application.exit()` | NOT RUN (kod var, TV'de doğrulanmadı) |
| Samsung IME (giriş ekranı native input) | NOT RUN — PENDING-PHYSICAL-TV (arama ekran klavyesiyle, IME gerektirmez) |
| AVPlay vs HTML5 `<video>` karşılaştırması | NOT RUN. HTML5 seçildi (özel altyazı, CSS letterbox, poster tabanlı bulanık arka plan). AVPlay TV/emülatör gerektirir |
| Uzun süreli oynatma (saatler), bellek sızıntısı | NOT RUN — PENDING-PHYSICAL-TV |
| 4K ekranda keskinlik | NOT RUN (tasarım 1920x1080, `transform: scale`; TV'de görsel kontrol gerekir) |
| Tizen emülatör yürüyüşü | NOT RUN — Package Manager TV uzantısı/emülatör kurulumu bu makinede başarısız ("Cannot install updates", WebCLI güncellemesi); CLI + JDK8 kuruldu, TV Extension/Emulator kurulamadı |
| İmzalı .wgt | NOT DONE — Samsung hesabı + TV DUID gerekir. `tizen security-profiles add` bu makinede NPE verdi (parola şifreleme). İmzasız paket: `npm run wgt:unsigned` |

## Yapı doğrulaması
- `npm run build` temiz (tsc strict + vite, 24 KB JS).
- `out/EclipseDrama-unsigned.wgt`: dist + `config.xml` (profile `tv-samsung`, privileges: internet, tv.inputdevice, display) zip'i. Gerçek TV kurulumu için imzalanmalı.
