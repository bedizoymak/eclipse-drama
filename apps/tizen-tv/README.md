# Eclipse Drama TV (Samsung Tizen)
Vanilla TypeScript + Vite, HTML5 `<video>`. Backend: mevcut Eclipse Drama API (hesap, katalog, altyazı WebVTT, favoriler, geçmiş) — ayrı DB yok.

    npm ci && npm run build      # dist/
    npm test                     # birim testleri
    node test/e2e-ui.mjs         # gerçek backend + Chrome ile uçtan uca (ffmpeg + Chrome gerekir)
    npm run wgt:unsigned         # out/EclipseDrama-unsigned.wgt (TV'ye kurulamaz)
    npm run wgt                  # imzalı .wgt (Tizen CLI + güvenlik profili)
    npm run deploy -- <TV_IP>    # sdb connect + install + launch

Kurulum rehberi: `TV_KURULUM.md` · Test sonuçları: `TEST_REPORT.md`. Tarayıcıda denemek için `npm run dev`.
