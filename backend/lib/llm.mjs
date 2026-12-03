// Pluggable LLM provider layer for the subtitle pipeline.
//   LLM_PROVIDER = ollama     native Ollama API (/api/chat; supports num_ctx, reports exact token counts)  [default]
//                = openai     any OpenAI-compatible /chat/completions endpoint (OpenAI, OpenRouter, vLLM, llama.cpp, LM Studio, ...)
//                = anthropic  Anthropic Messages API (Claude)
//   LLM_BASE_URL, LLM_API_KEY, LLM_MODEL, plus optional per-stage overrides LLM_MODEL_CORRECT / _TRANSLATE / _REVIEW / _MEMORY.
// Every call is metered (tokens in/out, wall time) into the ai_usage table so models can be compared objectively.
import { now } from './util.mjs';

export const STAGES = ['correct', 'translate', 'review', 'memory'];

export function llmConfig(env = process.env) {
  const provider = (env.LLM_PROVIDER || 'ollama').toLowerCase();
  const baseUrl = (env.LLM_BASE_URL || (provider === 'anthropic' ? 'https://api.anthropic.com' : provider === 'openai' ? 'https://api.openai.com/v1' : 'http://eclipse-llm:11434')).replace(/\/$/, '');
  const base = env.LLM_MODEL || (provider === 'anthropic' ? 'claude-sonnet-5-5' : provider === 'openai' ? 'gpt-4o-mini' : 'gemma3:4b');
  const models = { default: base };
  for (const s of STAGES) models[s] = env[`LLM_MODEL_${s.toUpperCase()}`] || base;
  return { provider, baseUrl, apiKey: env.LLM_API_KEY || '', models, numCtx: Number(env.LLM_NUM_CTX || 8192), timeoutMs: Number(env.LLM_TIMEOUT_MS || 40 * 60 * 1000) };
}

/** Public (secret-free) view for the admin panel. */
export const describeConfig = (c) => ({ provider: c.provider, baseUrl: c.baseUrl, models: c.models, numCtx: c.numCtx, keyConfigured: Boolean(c.apiKey) });

/** Pulls the first JSON object/array out of a model reply (handles ```json fences and chatter around it). */
export function parseJson(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try { return JSON.parse(t); } catch { /* fall through */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch { /* fall through */ } }
  const c = t.indexOf('['), d = t.lastIndexOf(']');
  if (c >= 0 && d > c) { try { return JSON.parse(t.slice(c, d + 1)); } catch { /* fall through */ } }
  throw new Error('model did not return valid JSON');
}

export function createLlm({ db, config = llmConfig(), fetchImpl = fetch, log = console.log }) {
  db.exec(`CREATE TABLE IF NOT EXISTS ai_usage(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, drama_id TEXT, ep_num INTEGER, stage TEXT, provider TEXT, model TEXT,
    tokens_in INTEGER, tokens_out INTEGER, ms INTEGER, ok INTEGER, error TEXT);`);
  for (const col of ['reply TEXT', 'prompt_chars INTEGER']) { try { db.exec(`ALTER TABLE ai_usage ADD COLUMN ${col}`); } catch { /* already migrated */ } }
  const ins = db.prepare('INSERT INTO ai_usage(ts,drama_id,ep_num,stage,provider,model,tokens_in,tokens_out,ms,ok,error,reply,prompt_chars) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');

  async function rawCall({ model, system, user, json, schema, maxTokens, temperature, retry }) {
    const signal = AbortSignal.timeout(config.timeoutMs);
    if (config.provider === 'ollama') {
      // Streamed (NDJSON): headers arrive immediately, so slow CPU generation never trips the client's header timeout,
      // and aborting the request really stops generation on the server.
      const r = await fetchImpl(`${config.baseUrl}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal,
        body: JSON.stringify({ model, stream: true, ...(json ? { format: schema || 'json' } : {}), keep_alive: '30m', // a JSON schema constrains decoding: small models cannot ramble or emit invalid JSON
          options: { temperature, num_ctx: config.numCtx, num_predict: maxTokens, ...(retry ? { repeat_penalty: 1.15, top_p: 0.9 } : {}) },
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(`ollama HTTP ${r.status}: ${j.error || ''}`.slice(0, 300)); }
      let text = '', tin = 0, tout = 0, buf = '';
      const eat = (line) => { if (!line.trim()) return; const o = JSON.parse(line); if (o.error) throw new Error(`ollama: ${o.error}`); text += o.message?.content || ''; if (o.prompt_eval_count != null) tin = o.prompt_eval_count; if (o.eval_count != null) tout = o.eval_count; };
      const dec = new TextDecoder();
      for await (const chunk of r.body) { buf += dec.decode(chunk, { stream: true }); let i; while ((i = buf.indexOf('\n')) >= 0) { eat(buf.slice(0, i)); buf = buf.slice(i + 1); } }
      eat(buf);
      return { text, tin, tout };
    }
    if (config.provider === 'openai') {
      const r = await fetchImpl(`${config.baseUrl}/chat/completions`, { method: 'POST', signal,
        headers: { 'content-type': 'application/json', ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}) },
        body: JSON.stringify({ model, temperature, max_tokens: maxTokens, ...(json ? { response_format: { type: 'json_object' } } : {}),
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`openai-compatible HTTP ${r.status}: ${j.error?.message || ''}`.slice(0, 300));
      return { text: j.choices?.[0]?.message?.content || '', tin: j.usage?.prompt_tokens || 0, tout: j.usage?.completion_tokens || 0 };
    }
    if (config.provider === 'anthropic') {
      const r = await fetchImpl(`${config.baseUrl}/v1/messages`, { method: 'POST', signal,
        headers: { 'content-type': 'application/json', 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model, max_tokens: maxTokens, temperature, system, messages: [{ role: 'user', content: user }] }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`anthropic HTTP ${r.status}: ${j.error?.message || ''}`.slice(0, 300));
      return { text: (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join(''), tin: j.usage?.input_tokens || 0, tout: j.usage?.output_tokens || 0 };
    }
    throw new Error(`unknown LLM_PROVIDER "${config.provider}"`);
  }

  /** chat({stage, system, user, json, maxTokens, temperature, ctx:{dramaId,epNum}}) -> {text, data?, tokensIn, tokensOut, ms, model} */
  async function chat({ stage, system, user, json = true, schema = null, maxTokens = 2048, temperature = 0.2, ctx = {} }) {
    const model = ctx.model || config.models[stage] || config.models.default; // ctx.model = per-job override (A/B model evaluation)
    const t0 = Date.now();
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const out = await rawCall({ model, system, user: attempt ? `${user}\n\nIMPORTANT: your previous reply was not valid JSON. Reply with ONLY the JSON object, nothing else.` : user, json, schema, maxTokens, temperature: attempt ? 0.4 : temperature, retry: attempt > 0 });
        const ms = Date.now() - t0;
        let data;
        if (json) data = parseJson(out.text);
        ins.run(now(), ctx.dramaId || null, ctx.epNum ?? null, stage, config.provider, model, out.tin, out.tout, ms, 1, null, String(out.text).slice(0, 8000), user.length);
        return { text: out.text, data, tokensIn: out.tin, tokensOut: out.tout, ms, model };
      } catch (e) {
        lastErr = e;
        log(`[llm] ${stage} attempt ${attempt + 1} failed: ${e.message}`);
        ins.run(now(), ctx.dramaId || null, ctx.epNum ?? null, stage, config.provider, model, 0, 0, Date.now() - t0, 0, String(e.message).slice(0, 300), null, user.length);
      }
    }
    throw lastErr;
  }

  const usageSummary = (dramaId, since = '') => db.prepare(`SELECT stage, model, COUNT(*) calls, SUM(tokens_in) tokens_in, SUM(tokens_out) tokens_out, SUM(ms) ms, SUM(1-ok) failures
    FROM ai_usage WHERE drama_id=? AND ts>=? GROUP BY stage, model`).all(dramaId, since);

  return { chat, config, usageSummary };
}
