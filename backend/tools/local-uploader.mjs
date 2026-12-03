// Local, login-free uploader. Runs ONLY on this PC (127.0.0.1) and forwards uploads to the server using the
// saved password, so the browser needs no login. Usage: node tools/local-uploader.mjs   -> http://localhost:9000
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER = (process.env.SERVER_URL || 'https://drama.eclipsemuhendislik.com').replace(/\/$/, '');
const PASSWORD = process.env.ACCESS_PASSWORD || fs.readFileSync(path.join(here, '..', '.prod-password.txt'), 'utf8').trim();
let token = null;
async function auth(force) {
  if (token && !force) return token;
  const r = await fetch(`${SERVER}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
  if (!r.ok) throw new Error(`login failed (${r.status})`);
  return (token = (await r.json()).token);
}

const core = () => fs.readFileSync(path.join(here, '..', 'uploader-core.js'), 'utf8');
const page = () => `<!doctype html><meta charset=utf-8><title>Eclipse Drama – Yükle</title>
<style>body{font:15px system-ui;background:#0b0b0f;color:#eee;max-width:720px;margin:30px auto;padding:0 16px}input,button{font:inherit;padding:9px;border-radius:8px;border:1px solid #333;background:#1b1b25;color:#eee}
button{background:#e50914;border:0;font-weight:700;cursor:pointer}button.s{background:#2a2a36}button:disabled{opacity:.5}#drop{border:2px dashed #555;border-radius:12px;padding:36px;text-align:center;margin:14px 0}#info{margin-top:12px;color:#9ca3af}</style>
<h2>Eclipse Drama – Klasör yükle</h2>
<div id=drop>Bir <b>klasörü</b> sürükle-bırak<br><small>bölüm videoları + .vtt/.srt altyazılar + cover.jpg</small>
<p><button class=s onclick="pickDir.click()">Klasör seç</button> <button class=s onclick="pickFiles.click()">Dosya seç</button></p>
<input id=pickDir type=file webkitdirectory directory multiple hidden><input id=pickFiles type=file multiple hidden></div>
<p>Kapak resmi (isteğe bağlı): <input type=file id=coverPick accept="image/*"></p>
<input id=series placeholder="Dizi adı (boşsa klasör adı)" style="width:65%"> <button id=goBtn onclick=startUpload() disabled>Yükle ve içe aktar</button><div id=info></div>
<script>
const $=id=>document.getElementById(id),setInfo=t=>$('info').textContent=t;
async function uploadOne(series,name,file){const r=await fetch('/up/'+encodeURIComponent(series)+'/'+encodeURIComponent(name),{method:'POST',body:file});if(!r.ok)throw new Error(r.status+' '+await r.text())}
async function importSeries(series){const r=await fetch('/import/'+encodeURIComponent(series),{method:'POST'});return await r.text()+' – Uygulamada "İçe aktarma işleri"nden izle.'}
${core()}
wireUploader();
</script>`;

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    if (req.method === 'GET' && u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(page()); }
    if (req.method === 'POST' && u.pathname.startsWith('/up/')) {
      const [, , folder, file] = u.pathname.split('/');
      const r = await fetch(`${SERVER}/uploads/${folder}/${file}`, { method: 'POST', headers: { authorization: `Bearer ${await auth()}`, 'content-length': req.headers['content-length'] }, body: req, duplex: 'half' });
      res.writeHead(r.status); return res.end(await r.text());
    }
    if (req.method === 'POST' && u.pathname.startsWith('/import/')) {
      const folder = decodeURIComponent(u.pathname.slice(8));
      const r = await fetch(`${SERVER}/imports`, { method: 'POST', headers: { authorization: `Bearer ${await auth()}`, 'content-type': 'application/json' }, body: JSON.stringify({ url: `folder:${folder}`, onDuplicate: 'merge' }) });
      const j = await r.json(); res.writeHead(200); return res.end(r.ok ? `Tamam: iş başladı (${j.job?.status || 'queued'})` : `Hata: ${j.error?.message}`);
    }
    res.writeHead(404); res.end();
  } catch (e) { res.writeHead(500); res.end(String(e.message || e)); }
}).listen(9000, '127.0.0.1', () => console.log('Yükleyici hazır: http://localhost:9000'));
