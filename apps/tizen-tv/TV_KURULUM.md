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

## Sorun giderme
- **Kurulum "Error -4 / signature" hatası**: sertifikadaki DUID TV ile uyuşmuyor → B adımını doğru DUID ile tekrarlayın.
- **sdb connect başarısız**: PC IP'si TV'de doğru mu, TV yeniden başlatıldı mı, güvenlik duvarı 26101 portu.
- **Sertifika süresi**: Samsung geliştirici sertifikaları sınırlı süreli; dolunca B + C'yi tekrarlayın.

## Not: bu bilgisayarda otomatik kurulum durumu
Tizen Studio CLI ve JDK 8 kuruldu, fakat Package Manager "Cannot install updates" hatasıyla **TV Extensions, Samsung Certificate Extension ve Emulator** paketlerini kuramadı; bu yüzden B adımındaki Certificate Manager yok. Çözüm: Tizen Studio'yu grafik arayüzlü tam sürümle (developer.tizen.org) kurun → *Package Manager → Extension SDK* → **TV Extensions** + **Samsung Certificate Extension** → *Tools → Certificate Manager*. Ayrıca CLI'nin `security-profiles add` komutu burada NPE verdi; profili Certificate Manager ile oluşturmak daha güvenilir. İmzasız test paketi: `npm run wgt:unsigned`.
