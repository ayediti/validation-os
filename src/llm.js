// One client for every free provider (all expose OpenAI-compatible endpoints).
// - Fallback chain: if a provider is rate-limited/down, the next one is used.
// - JSON mode + tolerant parsing + a self-repair turn when output is invalid.
// - Optional `validate(obj)` hook: returns an error string to trigger a repair turn.
// - Token / call accounting per project (feeds the AI Disclosure numbers).
// - Response cache keyed on the prompt => identical reruns cost 0 tokens.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { extractJSON, hash, sleep } from './util.js';

const CACHE_DIR = path.join(config.dataDir, 'cache', 'llm');

export class LLMUnavailable extends Error {}

// Providers that rejected response_format once are remembered to avoid wasting calls.
const noJsonMode = new Set();
// Providers in cool-down after a long rate limit: id -> timestamp until which to skip.
const coolDown = new Map();

export function providersStatus() {
  return config.providers.map((p) => ({ id: p.id, label: p.label, model: p.model, plan: p.plan }));
}

function emptyUsage() {
  return { calls: 0, cachedCalls: 0, promptTokens: 0, completionTokens: 0, byProvider: {}, byAgent: {} };
}

export function addUsage(usage, providerId, agent, u) {
  if (!usage) return;
  usage.calls++;
  usage.promptTokens += u.prompt_tokens ?? 0;
  usage.completionTokens += u.completion_tokens ?? 0;
  const p = (usage.byProvider[providerId] ??= { calls: 0, tokens: 0 });
  p.calls++;
  p.tokens += (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0);
  const a = (usage.byAgent[agent] ??= { calls: 0, tokens: 0 });
  a.calls++;
  a.tokens += (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0);
}
export { emptyUsage };

async function callProvider(p, messages, { json, temperature, maxTokens, timeout }) {
  const body = { model: p.model, messages, temperature, max_tokens: maxTokens, ...(p.extra ?? {}) };
  if (json && !noJsonMode.has(p.id)) body.response_format = { type: 'json_object' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(p.baseUrl.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.apiKey}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`${p.id} HTTP ${res.status}: ${text.slice(0, 240)}`);
      err.status = res.status;
      err.retryAfter = Number(res.headers.get('retry-after')) || null;
      err.body = text;
      throw err;
    }
    const data = JSON.parse(text);
    const content = data.choices?.[0]?.message?.content ?? '';
    if (!content) throw Object.assign(new Error(`${p.id} returned empty content`), { status: 502 });
    return { content, usage: data.usage ?? {} };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * chat({ agent, system, user, json=true, temperature=0.2, maxTokens=2048, validate, usage, log })
 * Returns parsed JSON (json=true) or text.
 */
export async function chat(opts) {
  const {
    agent = 'agent', system, user, json = true, temperature = 0.2, maxTokens = 2048,
    validate, usage, log = () => {}, timeout = 90000, cache = true,
  } = opts;
  if (!config.providers.length) {
    throw new LLMUnavailable('No LLM provider configured. Add a free GROQ_API_KEY or GEMINI_API_KEY to .env (see .env.example).');
  }
  const baseMessages = [
    { role: 'system', content: system + (json ? '\n\nRespond with a single valid JSON object and nothing else.' : '') },
    { role: 'user', content: user },
  ];
  const key = hash(JSON.stringify({ baseMessages, json, temperature }));
  const cacheFile = path.join(CACHE_DIR, key + '.json');
  if (cache) {
    try {
      const hit = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
      if (usage) usage.cachedCalls++;
      return hit.result;
    } catch { /* miss */ }
  }

  // Scheduler: always use the first provider that is not cooling down. A rate limit
  // puts that provider in cool-down for its Retry-After and the call moves on to the next
  // one (free-tier quotas are per model). Only if ALL are cooling do we wait, if briefly.
  const errors = [];
  const failed = new Set(); // providers that failed for non-rate-limit reasons in this call
  for (let hop = 0; hop < 12; hop++) {
    const now = Date.now();
    const usable = config.providers.filter((q) => !failed.has(q.id));
    if (!usable.length) break;
    let p = usable.find((q) => (coolDown.get(q.id) ?? 0) <= now);
    if (!p) {
      const next = usable.reduce((a, b) => ((coolDown.get(a.id) ?? 0) <= (coolDown.get(b.id) ?? 0) ? a : b));
      const wait = (coolDown.get(next.id) ?? 0) - now;
      if (wait > 70000) {
        errors.push('all providers are rate-limited (daily quota?)');
        break;
      }
      log(`all models busy (free-tier limits), waiting ${Math.ceil(wait / 1000)}s`);
      await sleep(wait + 250);
      p = next;
    }
    let messages = [...baseMessages];
    let transientRetries = 2;
    let repairs = 2;
    let rateLimited = false;
    while (true) {
      let out;
      try {
        out = await callProvider(p, messages, { json, temperature, maxTokens, timeout });
      } catch (err) {
        if (err.status === 400 && json && /response_format|json/i.test(err.body ?? '') && !noJsonMode.has(p.id)) {
          noJsonMode.add(p.id);
          continue; // retry same provider without JSON mode
        }
        if (err.status === 429) {
          const wait = (err.retryAfter ?? 0) * 1000 || 15000;
          coolDown.set(p.id, Date.now() + wait);
          if (config.providers.length > 1) log(`${p.id} rate-limited for ${Math.ceil(wait / 1000)}s, routing to next model`);
          rateLimited = true;
          break;
        }
        if ((err.status >= 500 || err.name === 'AbortError' || !err.status) && transientRetries-- > 0) {
          await sleep(1500);
          continue;
        }
        errors.push(`${p.id}: ${err.message}`);
        failed.add(p.id);
        break;
      }
      addUsage(usage, p.id, agent, out.usage);
      if (!json) {
        await saveCache(cacheFile, out.content, p);
        return out.content;
      }
      let parsed;
      let problem = null;
      try {
        parsed = extractJSON(out.content);
        problem = validate ? validate(parsed) : null;
      } catch (e) {
        problem = 'Invalid JSON: ' + e.message;
      }
      if (!problem) {
        await saveCache(cacheFile, parsed, p);
        return parsed;
      }
      if (repairs-- > 0) {
        log(`${agent}: output rejected (${problem.slice(0, 120)}), asking model to repair`);
        messages = [
          ...baseMessages,
          { role: 'assistant', content: out.content.slice(0, 6000) },
          { role: 'user', content: `Your previous answer was rejected: ${problem}\nReturn the corrected, complete JSON object only.` },
        ];
        continue;
      }
      errors.push(`${p.id}: could not produce valid output (${problem.slice(0, 160)})`);
      failed.add(p.id);
      break;
    }
    if (rateLimited) continue;
  }
  throw new LLMUnavailable('All LLM providers failed: ' + errors.join(' | '));
}

async function saveCache(file, result, provider) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  await fs.writeFile(file, JSON.stringify({ t: Date.now(), provider: provider.id, model: provider.model, result }));
}

/** Small schema helper for `validate`: checks required keys and array-ness. */
export function requireKeys(spec) {
  return (obj) => {
    if (!obj || typeof obj !== 'object') return 'Top level must be a JSON object';
    for (const [k, type] of Object.entries(spec)) {
      const v = obj[k];
      if (type === 'array' && !Array.isArray(v)) return `"${k}" must be an array`;
      if (type === 'string' && typeof v !== 'string') return `"${k}" must be a string`;
      if (type === 'object' && (typeof v !== 'object' || v === null || Array.isArray(v))) return `"${k}" must be an object`;
    }
    return null;
  };
}
