// Deterministic stand-ins for the Whisper worker and an Ollama-compatible LLM, used to test pipeline LOGIC
// (persistence, memory carry-over, resume, guards). Real-model quality is measured separately (see eval/).
import http from 'node:http';

const listen = (handler) => new Promise((resolve) => {
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => handler(req, res, b ? JSON.parse(b) : {}));
  }).listen(0, '127.0.0.1', () => resolve({ srv, url: `http://127.0.0.1:${srv.address().port}` }));
});
const send = (res, code, obj) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)); };

export async function startFakeStt() {
  const calls = { transcribe: [], retranscribe: [] };
  const EP = {
    1: [[1, 3, 'I am Lio, banished to the border town', 'Leo, banished to the border town.'], [3.5, 6, 'The system gave me gold coins', null], [7, 9, 'Lord Lio, we must hurry', 'Lord Leo, we must hurry.']],
    2: [[1, 3, 'Lio is back in the capital', 'Leo is back in the capital.'], [4, 6, 'The Lord system is awake', null]],
  };
  const { srv, url } = await listen((req, res, body) => {
    const n = Number(/e(\d+)\.mp4/.exec(body.file || '')?.[1] || 0);
    if (req.url === '/transcribe') {
      calls.transcribe.push({ file: body.file, prompt: body.prompt });
      const segs = EP[n]; if (!segs) return send(res, 500, { error: 'no such episode' });
      return send(res, 200, { language: 'zh', duration: 10, model: 'fake-small', secs: 1, segments: segs.map(([s, e], i) => ({ start: s, end: e, text: `原文${i + 1}` })), english: segs.map(([s, e, t]) => ({ start: s, end: e, text: t })) });
    }
    if (req.url === '/retranscribe') {
      calls.retranscribe.push(body);
      const hit = (EP[n] || []).find(([s]) => Math.abs(s - body.start) < 0.01);
      return send(res, 200, { text: '', english: hit?.[3] || '', language: body.language });
    }
    return send(res, 404, {});
  });
  return { url, calls, close: () => srv.close() };
}

export async function startFakeLlm() {
  const calls = []; const failures = { stage: null, times: 0 };
  const { srv, url } = await listen((req, res, body) => {
    if (req.url !== '/api/chat') return send(res, 404, {});
    const system = body.messages[0].content, user = body.messages[1].content;
    const stage = /\[stage:(\w+)\]/.exec(system)?.[1];
    const adjudicate = /two automatic decodings/.test(system);
    calls.push({ stage: adjudicate ? 'adjudicate' : stage, system, user, model: body.model, options: body.options, format: body.format });
    if (failures.stage === stage && failures.times > 0) { failures.times--; return send(res, 500, { error: 'simulated outage' }); }
    const peek = user.includes('INPUT_JSON:') ? JSON.parse(user.split('INPUT_JSON:\n')[1].split('\n')[0]) : null;
    if (failures.glitch && stage === failures.glitch && peek?.segments?.length > 1) return send(res, 200, { error: 'prediction aborted, token repeat limit reached' }); // model glitch on multi-line windows
    const input = user.includes('INPUT_JSON:') ? JSON.parse(user.split('INPUT_JSON:\n')[1].split('\n')[0]) : null;
    let out;
    if (adjudicate) out = { segments: input.segments.map((s) => ({ seq: s.seq, text: s.b, decision: 'use_b' })) };
    else if (stage === 'correct') {
      const memory = user.split('RELEVANT EARLIER LINES')[0] + (user.split('RELEVANT EARLIER LINES')[1] || '').split('PREVIOUSLY CORRECTED')[0];
      const knowsLeo = /Leo/.test(memory);
      const take = failures.partial && input.segments.length > 1 ? input.segments.slice(0, 1) : input.segments; // simulate a model that skips lines
      out = { segments: take.map((s) => {
        let text = s.en_raw; let recheck = null;
        if (/Lio/.test(text)) { if (knowsLeo) text = text.replace(/Lio/g, 'Leo'); else recheck = 'name unsure: Lio'; }
        if (!/[.!?]$/.test(text)) text += '.';
        if (failures.garbage) text = 'x'.repeat(400);
        return { seq: s.seq, text, confidence: 'high', recheck, note: text !== s.en_raw ? 'punctuation/name' : '' };
      }) };
    } else if (stage === 'memory') {
      const n = Number(/EPISODE (\d+)/.exec(user)?.[1]);
      out = { characters: /Leo/.test(user.split('CORRECTED TRANSCRIPT')[1] || '') ? [{ name: 'Leo', role: 'banished noble', relationships: ['lord of the border town'] }] : [], glossary: [{ term: 'Lord system', note: 'power system' }], episode_summary: `Episode ${n} summary.`, story_so_far: `Story through episode ${n}.`, open_threads: ['gold coins'] };
    } else if (stage === 'translate') {
      const repairing = /Previous attempt had these defects/.test(user);
      out = { segments: input.segments.map((s) => ({ seq: s.seq, tr: failures.badTranslate && !repairing && /border town/.test(s.en) ? 'Kısa.' : `TR ${s.en}` })), glossary_additions: input.segments.some((s) => /Lord/.test(s.en)) ? [{ term: 'Lord', tr: 'Lord', note: 'title kept' }] : [] };
    } else if (stage === 'review') {
      out = { segments: input.segments.map((s) => (/gold/.test(s.tr) ? { seq: s.seq, verdict: 'revised', tr: s.tr.replace('gold coins', 'altın para'), issues: ['unnatural'], note: 'fixed' } : { seq: s.seq, verdict: 'ok', tr: s.tr, issues: [], note: '' })) };
    }
    const text = JSON.stringify(out);
    return send(res, 200, { message: { content: text }, done: true, prompt_eval_count: Math.ceil(user.length / 4), eval_count: Math.ceil(text.length / 4) });
  });
  return { url, calls, failures, close: () => srv.close() };
}
