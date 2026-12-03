// Exports three plain-text files for one series: raw Whisper English, corrected English, Turkish translation.
//   node eval/export-txt.mjs <dramaId> <outDir> <title>
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const S = 'https://drama.eclipsemuhendislik.com';
const pw = fs.readFileSync(path.join(here, '..', '.prod-password.txt'), 'utf8').trim();
const T = (await (await fetch(S + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) })).json()).token;
const j = async (p) => (await fetch(S + p, { headers: { authorization: 'Bearer ' + T } })).json();
const [id, out, title] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const eps = (await j('/dramas/' + id)).drama.episodes;
const ts = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const files = { raw: [], en: [], tr: [] };
const head = { raw: 'ORİJİNAL İNGİLİZCE (Whisper çıktısı, düzeltilmemiş)', en: 'DÜZELTİLMİŞ İNGİLİZCE', tr: 'TÜRKÇE ÇEVİRİ' };
for (const k of Object.keys(files)) files[k].push(`${title}`, head[k], '='.repeat(60), '');
let total = 0;
for (const e of eps) {
  const r = await j(`/dramas/${id}/episodes/${e.episodeNumber}/subtitle-ai`);
  for (const k of Object.keys(files)) files[k].push(`--- BÖLÜM ${e.episodeNumber} ---`);
  for (const s of r.segments) {
    total++;
    const line = (t) => `[${ts(s.start)}] ${String(s.seq).padStart(2)}. ${t}`;
    files.raw.push(line(s.text_en_raw || s.text_orig));
    files.en.push(line(s.text_en ?? s.text_en_raw));
    files.tr.push(line(s.final ?? ''));
  }
  for (const k of Object.keys(files)) files[k].push('');
}
const names = { raw: '1_orijinal_ingilizce_whisper.txt', en: '2_duzeltilmis_ingilizce.txt', tr: '3_turkce_ceviri.txt' };
for (const k of Object.keys(files)) fs.writeFileSync(path.join(out, names[k]), '﻿' + files[k].join('\r\n'), 'utf8');
console.log('episodes', eps.length, 'lines', total);
