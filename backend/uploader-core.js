// Shared browser code for folder upload (admin panel + local uploader). Needs: $(id), setInfo(text), uploadOne(series, filename, file), importSeries(series).
const OK_EXT = /\.(mp4|m4v|mov|mkv|webm|avi|ts|ogv|vtt|srt|ass|jpe?g|png|webp|json)$/i;
const VIDEO_EXT = /\.(mp4|m4v|mov|mkv|webm|avi|ts|ogv)$/i;
const SUB_EXT = /\.(vtt|srt|ass)$/i;
let queue = [];

async function collectDropped(items) { // folders allowed
  const out = [];
  const walk = async (e, p) => {
    if (e.isFile) await new Promise((r) => e.file((f) => { out.push({ file: f, rel: p + f.name }); r(); }));
    else if (e.isDirectory) {
      const rd = e.createReader(); let batch;
      do { batch = await new Promise((r) => rd.readEntries(r)); for (const c of batch) await walk(c, p + e.name + '/'); } while (batch.length);
    }
  };
  for (const it of items) { const e = it.webkitGetAsEntry && it.webkitGetAsEntry(); if (e) await walk(e, ''); }
  return out;
}
const fromInput = (files) => [...files].map((f) => ({ file: f, rel: f.webkitRelativePath || f.name }));
function seriesName(typed) {
  if (typed) return typed;
  const r = queue.find((x) => x.rel.includes('/'));
  return r ? r.rel.split('/')[0] : '';
}
function setQueue(list) {
  queue = list.filter((x) => OK_EXT.test(x.rel));
  const v = queue.filter((x) => VIDEO_EXT.test(x.rel)).length, s = queue.filter((x) => SUB_EXT.test(x.rel)).length;
  setInfo(queue.length ? `${v} video, ${s} altyazı, ${queue.length - v - s} diğer dosya · dizi: ${seriesName($('series').value.trim()) || '(ad yaz)'}` : 'Uygun dosya yok');
  $('goBtn').disabled = !queue.length;
}
async function startUpload() {
  const name = seriesName($('series').value.trim());
  if (!name) return alert('Dizi adı gerekli');
  $('goBtn').disabled = true;
  let i = 0;
  const cv = $('coverPick') && $('coverPick').files[0];
  if (cv) queue = queue.filter((x) => !/^(cover|poster|folder)[.](jpe?g|png|webp)$/i.test(x.file.name)).concat([{ file: cv, rel: 'cover.' + (cv.name.split('.').pop() || 'jpg').toLowerCase() }]);
  for (const q of queue) {
    i++; setInfo(`Yükleniyor ${i}/${queue.length}: ${q.file.name}`);
    try { await uploadOne(name, q.rel.split('/').pop(), q.file); } catch (e) { $('goBtn').disabled = false; return setInfo('Yükleme hatası: ' + (e.message || e)); }
  }
  setInfo('Yükleme tamam, içe aktarma başlıyor…');
  try { setInfo(await importSeries(name)); } catch (e) { setInfo('İçe aktarma hatası: ' + (e.message || e)); }
  queue = [];
}
function wireUploader() {
  $('pickDir').onchange = (e) => setQueue(fromInput(e.target.files));
  $('pickFiles').onchange = (e) => setQueue(fromInput(e.target.files));
  $('drop').ondragover = (e) => e.preventDefault();
  $('drop').ondrop = async (e) => { e.preventDefault(); setQueue(await collectDropped(e.dataTransfer.items)); };
  $('series').oninput = () => queue.length && setQueue(queue);
}
