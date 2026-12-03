// Automatic subtitles: sends an episode to the local speech-to-text/translation worker (Whisper + Argos)
// and attaches the resulting Turkish WebVTT. Sequential persistent queue; never overwrites a manual subtitle.
import fs from 'node:fs';
import path from 'node:path';
import { json, now } from './util.mjs';

export function createAutoSubs({ db, mediaDir, sttUrl = process.env.STT_URL || 'http://eclipse-stt:8000', log = console.log }) {
  db.exec(`CREATE TABLE IF NOT EXISTS subtitle_jobs(drama_id TEXT, num INTEGER, status TEXT, error TEXT, language TEXT, cues INTEGER, updated TEXT, PRIMARY KEY(drama_id,num));`);
  let running = false;

  function enqueue(dramaId, nums, force = false) {
    const eps = db.prepare("SELECT num, subtitles FROM episodes WHERE drama_id=? AND video!='' ORDER BY num").all(dramaId);
    let queued = 0;
    for (const e of eps) {
      if (nums && !nums.includes(e.num)) continue;
      const subs = json(e.subtitles, []);
      if (!force && subs.some((t) => t.lang === 'tr')) continue; // already has Turkish (manual or auto)
      db.prepare(`INSERT INTO subtitle_jobs(drama_id,num,status,error,updated) VALUES(?,?, 'pending', NULL, ?)
        ON CONFLICT(drama_id,num) DO UPDATE SET status='pending', error=NULL, updated=excluded.updated`).run(dramaId, e.num, now());
      queued++;
    }
    kick();
    return queued;
  }

  const list = (dramaId) => db.prepare('SELECT num,status,error,language,cues FROM subtitle_jobs WHERE drama_id=? ORDER BY num').all(dramaId);

  async function runOne(job) {
    const ep = db.prepare('SELECT * FROM episodes WHERE drama_id=? AND num=?').get(job.drama_id, job.num);
    if (!ep || !ep.video) throw new Error('episode not found');
    const res = await fetch(`${sttUrl}/transcribe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ file: ep.video }), signal: AbortSignal.timeout(45 * 60 * 1000) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `STT HTTP ${res.status}`);
    if (!String(out.vtt || '').includes('-->')) throw new Error('no speech detected');
    const rel = `library/${job.drama_id}/e${String(ep.num).padStart(3, '0')}.tr.vtt`;
    fs.writeFileSync(path.join(mediaDir, rel), out.vtt);
    const subs = json(ep.subtitles, []).filter((t) => t.lang !== 'tr').concat([{ lang: 'tr', label: 'TR (otomatik)', file: rel, auto: true }]);
    db.prepare('UPDATE episodes SET subtitles=? WHERE id=?').run(JSON.stringify(subs), ep.id);
    return out;
  }

  async function kick() {
    if (running) return;
    running = true;
    try {
      for (;;) {
        const job = db.prepare("SELECT * FROM subtitle_jobs WHERE status='pending' ORDER BY updated LIMIT 1").get();
        if (!job) break;
        db.prepare("UPDATE subtitle_jobs SET status='running', updated=? WHERE drama_id=? AND num=?").run(now(), job.drama_id, job.num);
        try {
          const out = await runOne(job);
          db.prepare("UPDATE subtitle_jobs SET status='done', error=NULL, language=?, cues=?, updated=? WHERE drama_id=? AND num=?").run(out.language || '', out.cues || 0, now(), job.drama_id, job.num);
        } catch (e) {
          log(`[autosubs] ${job.drama_id} e${job.num} failed: ${e.message}`);
          db.prepare("UPDATE subtitle_jobs SET status='failed', error=?, updated=? WHERE drama_id=? AND num=?").run(String(e.message || e).slice(0, 300), now(), job.drama_id, job.num);
        }
      }
    } finally { running = false; }
  }

  function resumeOnStartup() {
    db.prepare("UPDATE subtitle_jobs SET status='pending' WHERE status='running'").run();
    kick();
  }

  return { enqueue, list, kick, resumeOnStartup };
}
