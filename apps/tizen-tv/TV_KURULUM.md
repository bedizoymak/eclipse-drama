# Eclipse Drama — Samsung TV (QE55S90HAEXTK, Tizen 10) kurulum rehberi

Kişisel kullanım; mağaza yayını yok. Üç şey gerekir: **TV'de Developer Mode**, **Samsung hesabıyla sertifika**, **.wgt kurulumu**.

## A) TV'de Developer Mode (≈2 dk)
1. TV ve bilgisayar **aynı ağda** olsun (bilgisayarın IP'sini not edin: `ipconfig`).
2. TV: **Ana Ekran → Uygulamalar (Apps)** bölümüne girin.
3. Uzaktan kumandada **1 2 3 4 5** tuşlarına sırayla basın (ekran tuş takımı çıkarsa onunla yazın).
4. Açılan "Geliştirici Modu" penceresinde **Developer mode: On**; **Host PC IP** alanına bilgisayarınızın IP'sini yazın → **Tamam**.
5. TV'yi **kapatıp açın** (tam yeniden başlatma). TV'nin IP'sini not edin (Ayarlar → Genel → Ağ → Ağ Durumu).
6. TV'nin **DUID**'ini öğrenin: Tizen Studio Device Manager veya `sdb connect <TV_IP>` + `sdb -s <TV_IP>:26101 shell 0 getduid`.

> 12345 çalışmazsa: Samsung TV'de menü model/yazılıma göre değişebilir; Ayarlar → Destek → Cihaz Bakımı → Yazılım Güncelleme sürümünü kontrol edin ve tekrar deneyin.

## B) Sertifika (Samsung hesabı gerekir — bu adımı yalnız siz yapabilirsiniz)
Tizen Studio kurulu: `C:\Users\Bediz\tizen-studio`. **Certificate Manager**'ı açın (`tizen-studio\tools\certificate-manager\certificate-manager.exe`):
1. **+** → **Samsung** → cihaz tipi **TV** → **Author certificate: Create a new certificate** (ad: `EclipseDramaTV`, parola belirleyin).
2. **Distributor certificate: Samsung** → **Sign in with Samsung account** (tarayıcı açılır, giriş yapın) → **Privilege: Public**.
3. **DUID** kutusuna TV'nizin DUID'ini girin (adım A-6) → **Finish**. Profil adı: `EclipseDramaTV`.

## C) Paketleme ve kurulum
```powershell
cd apps\tizen-tv
npm ci
npm run wgt                      # build + imzalı out\EclipseDrama.wgt (profil: EclipseDramaTV)
npm run deploy -- <TV_IP>        # sdb connect + install + launch
```
İlk açılışta: sunucu adresi `https://drama.eclipsemuhendislik.com`, parola = kendi parolanız (uygulamada saklanmaz; yalnız token TV'de tutulur).

## Uzaktan kumanda
OK = seç/duraklat · ◀▶ = ±10 sn (hızlı basınca artar) · ▲▼ (oynatıcıda) = önceki/sonraki bölüm · Geri = çık · ⏪⏩ = ±30 sn · **Kırmızı** altyazı aç/kapat · **Yeşil** arka plan (bulanık/siyah) · **Sarı** altyazı boyutu.

## iPhone ile kumanda (aynı Wi-Fi, sürüm 1.1.0)
1. TV'de Eclipse Drama açık ve oturum açılmış olsun. Telefon ile TV aynı Wi-Fi ağında olmalı.
2. iPhone'da bir bölümde **TV'de oynat**'a (veya oynatıcıdaki yayın simgesine ya da Ayarlar → **TV kumandası**'na) dokunun. iOS ilk seferde **Yerel Ağ** izni sorar: **İzin Ver**.
3. Listeden TV'yi seçin; bulunamazsa TV'de **Ayarlar → "Bu TV'nin IP adresi"** satırındaki adresi telefona elle girin.
4. Telefonda **TV'de kod göster** → TV'nin sağ üstünde 6 haneli kod çıkar → kodu telefona girin. Eşleşme bir kez yapılır; TV yalnızca eşleşmiş telefonların komutlarını kabul eder (5 yanlış denemede kod iptal olur, kod 2 dakika geçerlidir).
5. Bazı TV'ler ilk bağlantıda "Bu cihaza izin verilsin mi?" diye sorabilir (Samsung Smart View, port 8002): kumandayla **İzin ver**.

Nasıl çalışır: telefon yalnızca kontrol mesajı gönderir. Bölümü TV kendi oturumuyla bulur ve videoyu doğrudan Eclipse Drama sunucusundan çeker; telefon kilitlense veya ağdan çıksa da TV oynatmaya devam eder. Bağlantı yerel ağdadır, sunucu üzerinden aktarılmaz:
- **Birincil yol:** TV'nin kendi Samsung Smart View (MSF) kanalı (`ws://<TV>:8001`, gerekirse `wss://<TV>:8002`).
- **Yedek yol:** Smart View kapalıysa TV, telefona kendisi bağlanır (telefonda TV ekranı açıkken port 47811). TV'de **Ayarlar → "Ağda telefon ara"**.
- Ses düğmeleri TV'nin sesini değiştirir (`tvaudiocontrol`); izin yoksa oynatıcının sesine düşer. Hız 0,5×–2× arası istenir; TV oynatıcısı uygulamazsa telefon bunu gösterir.
- Eşleşmeleri kaldırmak: TV'de **Ayarlar → Eşleşmiş telefonlar**, telefonda **TV kumandası → Eşleşmiş TV'leri unut**.

## Sorun giderme
- **Kurulum "Error -4 / signature" hatası**: sertifikadaki DUID TV ile uyuşmuyor → B adımını doğru DUID ile tekrarlayın.
- **sdb connect başarısız**: PC IP'si TV'de doğru mu, TV yeniden başlatıldı mı, güvenlik duvarı 26101 portu.
- **Sertifika süresi**: Samsung geliştirici sertifikaları sınırlı süreli; dolunca B + C'yi tekrarlayın.
- **Türkçe Windows'ta Tizen CLI çöküyor** (`security-profiles list/add` veya `package` → NullPointerException): Java, Türkçe yerelde `Windows` adını tanıyamıyor (`WİNDOWS`). Betikler Tizen CLI'ı artık `JAVA_TOOL_OPTIONS="-Duser.language=en -Duser.country=US"` ile çalıştırıyor; CLI'ı elle çalıştırırken aynı değişkeni verin.
- **Tizen Studio `C:\tizen-studio` altında**: betikler sırayla `TIZEN_HOME`, `%USERPROFILE%\tizen-studio` ve `C:\tizen-studio` konumlarını dener.
- **`Failed to install` (ayrıntısız)**: paket adında boşluk varsa TV kurmuyor. `npm run wgt` imzalı paketi `out/EclipseDrama.wgt` adıyla üretir; `npm run deploy -- <TV_IP>` yalnızca bu imzalı dosyayı kurar.
- **bediz-dell'de doğrulanan kurulum (2026-12-06)**: profil `EclipseS90H` (TV DUID RLCAXUDGTIGQC), TV 192.168.1.108. Komut: `set TIZEN_CERT_PROFILE=EclipseS90H && npm run wgt && npm run deploy -- 192.168.1.108`.

## Not: bu bilgisayarda otomatik kurulum durumu
Tizen Studio CLI ve JDK 8 kuruldu, fakat Package Manager "Cannot install updates" hatasıyla **TV Extensions, Samsung Certificate Extension ve Emulator** paketlerini kuramadı; bu yüzden B adımındaki Certificate Manager yok. Çözüm: Tizen Studio'yu grafik arayüzlü tam sürümle (developer.tizen.org) kurun → *Package Manager → Extension SDK* → **TV Extensions** + **Samsung Certificate Extension** → *Tools → Certificate Manager*. Ayrıca CLI'nin `security-profiles add` komutu burada NPE verdi; profili Certificate Manager ile oluşturmak daha güvenilir. İmzasız test paketi: `npm run wgt:unsigned`.
