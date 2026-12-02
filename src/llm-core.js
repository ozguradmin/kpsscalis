// Model çağrısının çekirdeği: hem Worker'da (env.AI) hem de Node'daki değerlendirme betiğinde (REST) aynı kod çalışır.

// Workers AI fiyatları (USD / 1M token, girdi-çıktı). Kaynak: /ai/models/search, Eylül 2026.
export const PRICES = {
  '@cf/openai/gpt-oss-120b': [0.35, 0.75],
  '@cf/openai/gpt-oss-20b': [0.2, 0.3],
  '@cf/zai-org/glm-5.3': [1.4, 4.4],
  '@cf/zai-org/glm-5.3-flash': [0.15, 0.5],
  '@cf/zai-org/glm-5.2': [1.4, 4.4],
  '@cf/zai-org/glm-4.7-flash': [0.0605, 0.4],
  '@cf/moonshotai/kimi-k2.6': [0.95, 4],
  '@cf/moonshotai/kimi-k2.7-code': [0.95, 4],
  '@cf/deepseek-ai/deepseek-v4-flash-0731': [0.44, 1.32],
  '@cf/deepseek-ai/deepseek-v4-pro-0813': [1.32, 3.96],
  '@cf/deepseek-ai/deepseek-v4.1-flash-1017': [0.3, 1.2],
  '@cf/thinkingmachines/inkling-2-small': [0.3, 1],
  '@cf/google/gemma-4-26b-a4b-it': [0.1, 0.3],
  '@cf/qwen/qwen3-30b-a3b-fp8': [0.0509, 0.335],
  '@cf/qwen/qwen3.8-27b': [0.45, 3.2],
  '@cf/nvidia/nemotron-3-120b-a12b': [0.5, 1.5],
  '@cf/mistralai/mistral-small-3.1-24b-instruct': [0.351, 0.555],
  '@cf/meta/llama-4-scout-17b-16e-instruct': [0.27, 0.85],
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast': [0.293, 2.253],
  '@cf/ibm-granite/granite-4.0-h-micro': [0.017, 0.112],
  '@cf/meta/llama-3.2-11b-vision-instruct': [0.0485, 0.676],
  '@cf/baai/bge-m3': [0.012, 0],
  // Runware (rw: öneki, OpenAI uyumlu uç nokta). Kaynak: runware.ai/docs/models, Kasım 2026.
  'rw:deepseek:v4@flash': [0.076, 0.153],
  'rw:deepseek:v4@pro': [0.961, 1.92],
  'rw:deepseek:v4.1@flash': [0.15, 0.6],
  'rw:zai:glm@5.3-flash': [0.15, 0.5],
  'rw:google:gemma@4-31b': [0.102, 0.297],
  'rw:google:gemini@3.8-flash': [0.75, 3.75],
  'rw:anthropic:claude@haiku-5.5': [0.1, 0.5],
  'rw:anthropic:claude@sonnet-5.5': [2, 10],
  'rw:alibaba:qwen@4-max': [1.5, 4.5],
  'rw:openai:gpt@6.2-sol': [2, 10],
};

// Runware: OpenAI uyumlu sohbet uç noktası. Workers AI'a özel alanlar gönderilmez.
const RUNWARE_URL = 'https://api.runware.ai/v1/chat/completions';
export async function runwareChat(key, model, body) {
  if (!key) throw new Error('RUNWARE_KEY yok');
  const { chat_template_kwargs, max_completion_tokens, ...rest } = body;
  // 429/503: istek işlenmeden reddedilir (çift ücret yok); Retry-After kadar bekleyip en fazla 3 kez dene
  const send = async (b) => {
    for (let i = 0; ; i++) {
      const res = await fetch(RUNWARE_URL, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(b) });
      const text = await res.text();
      if (res.ok) return JSON.parse(text);
      if ((res.status === 429 || res.status === 503) && i < 3) { await new Promise((r) => setTimeout(r, Math.min(Number(res.headers.get('retry-after')) * 1000 || 2000 * (i + 1), 15000))); continue; }
      const e = new Error(`Runware ${res.status}: ${text.slice(0, 300)}`); e.status = res.status; throw e;
    }
  };
  const b = { ...rest, model, max_tokens: max_completion_tokens };
  // 22 Kasım canlı ölçüm (src/rwprobe.js): Claude temperature'ı ve json_object'i reddediyor (sadece json_schema)
  if (model.startsWith('anthropic:')) {
    delete b.temperature; if (b.response_format?.type === 'json_object') delete b.response_format;
    // Haiku uzun işlerde reasoning_effort 'none'a rağmen görünmeyen düşünme token'ı harcıyor (30 Kasım-2 Aralık:
    // ön yazı 1400 tok'ta 504-953 krk, hakem 500 tok'ta 0 krk, bitiş=length → yedeğe düştü). Sınıra pay ekle.
    if (b.max_tokens) b.max_tokens += 2000;
  }
  try { return await send(b); } catch (e) {
    if (e.status === 400 && 'temperature' in b && /temperature/i.test(e.message)) { const { temperature, ...nb } = b; return send(nb); }
    // JSON modu desteklenmiyorsa onsuz bir kez daha dene (çıktıdaki JSON parseJSON ile ayıklanır)
    if (e.status === 400 && b.response_format && /response_format|json/i.test(e.message)) { const { response_format, ...nb } = b; return send(nb); }
    throw e;
  }
}

// Model adına göre sağlayıcı: "rw:" → Runware, diğerleri → Workers AI bağlaması
export function makeRunner(env) {
  return (model, body) => (model.startsWith('rw:') ? runwareChat(env.RUNWARE_KEY, model.slice(3), body) : env.AI.run(model, body));
}

// Düşünme (reasoning) açma/kapama desteği olan aileler; Mistral/Llama/Nemotron bu parametreyi reddediyor.
const THINK_TOGGLE = /^@cf\/.*(zai-org|qwen|deepseek|moonshotai|gemma-4)/;

export function costOf(model, usage) {
  const p = PRICES[model];
  if (!p || !usage) return 0;
  return ((usage.prompt_tokens || 0) * p[0] + (usage.completion_tokens || 0) * p[1]) / 1e6;
}

function escapeCtrlInStrings(s) {
  let out = '', inStr = false, esc = false;
  for (const c of s) {
    if (inStr) {
      if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false;
      else if (c === '\n') { out += '\\n'; continue; } else if (c === '\r') { out += '\\r'; continue; } else if (c === '\t') { out += '\\t'; continue; }
    } else if (c === '"') inStr = true;
    out += c;
  }
  return out;
}

// Çıktıdaki ilk geçerli JSON nesnesini/dizisini bulur (kod bloğu, önsöz vb. temizlenir).
export function parseJSON(text) {
  if (text == null) return null;
  if (typeof text === 'object') return text;
  let s = String(text).trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try { return JSON.parse(s); } catch (e) { /* devam */ }
  const starts = [s.indexOf('{'), s.indexOf('[')].filter((i) => i >= 0);
  if (!starts.length) return null;
  const start = Math.min(...starts);
  const open = s[start], close = open === '{' ? '}' : ']';
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) {
      const chunk = s.slice(start, i + 1);
      try { return JSON.parse(chunk); } catch (e) {
        try { return JSON.parse(chunk.replace(/,\s*([}\]])/g, '$1')); } catch (e2) { /* devam */ }
        // Claude (Runware'de json_object yok) metin içine kaçışsız satır sonu yazabiliyor (24 Kasım ön yazı yedeğe düştü)
        try { return JSON.parse(escapeCtrlInStrings(chunk)); } catch (e3) { return null; }
      }
    }
  }
  return null;
}

// Tek tip çağrı. runner(model, body) -> ham sonuç (env.AI.run veya REST)
export async function chatCore(runner, { model, messages, json = false, schema = null, tools = null, maxTokens = 1200, thinking = false, temperature = 0.2, effort = 'low', timeoutMs = 150000 }) {
  const body = { messages, max_completion_tokens: maxTokens, temperature };
  if (THINK_TOGGLE.test(model)) body.chat_template_kwargs = { enable_thinking: !!thinking };
  if (model.includes('gpt-oss')) body.reasoning_effort = thinking ? 'medium' : effort;
  // Runware: düşünmeyi kapatan tek parametre reasoning_effort 'none' (açıkken düşünme token sınırını yiyip cevap yarıda kalıyordu)
  if (model.startsWith('rw:')) body.reasoning_effort = thinking ? 'medium' : 'none';
  if (schema) body.response_format = { type: 'json_schema', json_schema: { name: 'out', schema, strict: false } };
  else if (json) body.response_format = { type: 'json_object' };
  if (tools) { body.tools = tools; body.tool_choice = 'auto'; }
  const t0 = Date.now();
  // Model bazen yanıt vermeden asılı kalıyor: üst süre koy (hata olursa çağıran taraf yeniden dener / yedek modele geçer)
  let timer;
  const raw = await Promise.race([runner(model, body), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`model ${model} ${timeoutMs / 1000} sn içinde yanıt vermedi`)), timeoutMs); })]).finally(() => clearTimeout(timer));
  const ms = Date.now() - t0;
  const r = raw && raw.result ? raw.result : raw;
  const msg = r?.choices?.[0]?.message || {};
  let content = msg.content ?? r?.response ?? '';
  if (Array.isArray(content)) content = content.map((c) => c.text || '').join('');
  const usage = r?.usage || {};
  content = typeof content === 'string' ? content : JSON.stringify(content);
  // Bazı modeller düşünmeyi içeriğe <think>...</think> olarak sızdırıyor
  content = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const out = {
    model, ms, usage,
    content,
    reasoning: msg.reasoning_content || msg.reasoning || '',
    toolCalls: (msg.tool_calls || []).map((t) => ({ id: t.id, name: t.function?.name, args: parseJSON(t.function?.arguments) || {} })),
    finish: r?.choices?.[0]?.finish_reason,
    cost: costOf(model, usage),
  };
  if (json || schema) out.json = parseJSON(out.content) ?? parseJSON(out.reasoning);
  return out;
}
