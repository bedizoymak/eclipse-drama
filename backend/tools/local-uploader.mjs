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

const page = `<!doctype html><meta charset=utf-8><title>Eclipse Drama – Yükle</title>
<style>body{font:15px system-ui;background:#0b0b0f;color:#eee;max-width:720px;margin:30px auto;padding:0 16px}
input,button{font:inherit;padding:9px;border-radius:8px;border:1px solid #333;background:#1b1b25;color:#eee}button{background:#e50914;border:0;font-weight:700;cursor:pointer}
#drop{border:2px dashed #555;border-radius:12px;padding:40px;text-align:center;margin:14px 0}#log{white-space:pre-wrap;color:#9ca3af}</style>
<h2>Eclipse Drama – Video yükle</h2>
<input id=name placeholder="Dizi adı" style="width:100%"><div id=drop>Dosyaları buraya sürükle veya <input id=f type=file multiple accept="video/*,image/*,.json"></div>
<button onclick=go()>Yükle ve içe aktar</button><div id=log></div>
<script>
const $=id=>document.getElementById(id),log=t=>$('log').textContent+=t+'\\n';
$('drop').ondragover=e=>e.preventDefault();$('drop').ondrop=e=>{e.preventDefault();$('f').files=e.dataTransfer.files};
async function go(){const name=$('name').value.trim(),fs=[...$('f').files];if(!name||!fs.length)return alert('Dizi adı ve dosya seç');
 for(const f of fs){log('Yükleniyor: '+f.name+' ('+Math.round(f.size/1e6)+' MB)…');const r=await fetch('/up/'+encodeURIComponent(name)+'/'+encodeURIComponent(f.name),{method:'POST',body:f});if(!r.ok)return log('HATA '+r.status+' '+await r.text())}
 log('Yükleme bitti, içe aktarma başlatılıyor…');const r=await fetch('/import/'+encodeURIComponent(name),{method:'POST'});log(await r.text());log('Uygulamada "İçe aktarma işleri" listesinden izleyebilirsin.')}
</script>`;

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    if (req.method === 'GET' && u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(page); }
    if (req.method === 'POST' && u.pathname.startsWith('/up/')) {
      const [, , folder, file] = u.pathname.split('/');
      const send = async () => fetch(`${SERVER}/uploads/${folder}/${file}`, { method: 'POST', headers: { authorization: `Bearer ${await auth()}`, 'content-length': req.headers['content-length'] }, body: req, duplex: 'half' });
      const r = await send();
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
