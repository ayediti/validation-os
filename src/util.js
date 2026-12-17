import crypto from 'node:crypto';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 24);

export const uid = (prefix = '') => prefix + crypto.randomBytes(5).toString('hex');

export const truncate = (s, n) => {
  s = String(s ?? '');
  return s.length <= n ? s : s.slice(0, n - 1) + '…';
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#x27': "'", '#39': "'", '#x2F': '/' };

export function decodeEntities(s) {
  return String(s ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

export function stripHtml(html) {
  return decodeEntities(
    String(html ?? '')
      .replace(/<(br|p|\/p|li|\/li|div|\/div)[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

/** Lowercase, unify quotes, drop punctuation, collapse whitespace. */
export function normalize(t) {
  return String(t ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[‘’‛`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Deterministic anti-hallucination check: is `quote` really present in `source`?
 * Exact match after normalisation, or >= 85% of the quote's word trigrams found
 * in the source (tolerates the model fixing a typo or dropping a filler word).
 * Returns { ok, score, method }.
 */
export function verifyQuote(quote, source) {
  const q = normalize(quote);
  const s = normalize(source);
  if (!q || q.split(' ').length < 3) return { ok: false, score: 0, method: 'too-short' };
  if (s.includes(q)) return { ok: true, score: 1, method: 'exact' };
  const qw = q.split(' ');
  const sw = s.split(' ');
  if (qw.length < 5) return { ok: false, score: 0, method: 'no-match' };
  const tri = new Set();
  for (let i = 0; i + 2 < sw.length; i++) tri.add(sw[i] + ' ' + sw[i + 1] + ' ' + sw[i + 2]);
  let hit = 0;
  let total = 0;
  for (let i = 0; i + 2 < qw.length; i++) {
    total++;
    if (tri.has(qw[i] + ' ' + qw[i + 1] + ' ' + qw[i + 2])) hit++;
  }
  const score = total ? hit / total : 0;
  return { ok: score >= 0.85, score: Math.round(score * 100) / 100, method: 'trigram' };
}

/** Pull the first JSON object/array out of a model response. */
export function extractJSON(text) {
  let t = String(text ?? '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  try {
    return JSON.parse(t);
  } catch { /* fall through */ }
  const start = t.search(/[[{]/);
  if (start === -1) throw new Error('No JSON found in model output');
  const open = t[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) {
      const candidate = t.slice(start, i + 1).replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(candidate);
    }
  }
  throw new Error('Unterminated JSON in model output');
}

/** Run `fn` over items with at most `n` in flight. Errors are captured, not thrown. */
export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try {
        out[idx] = { ok: true, value: await fn(items[idx], idx) };
      } catch (err) {
        out[idx] = { ok: false, error: err };
      }
    }
  });
  await Promise.all(workers);
  return out;
}

export const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

export const asArray = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);

export const uniqBy = (arr, key) => {
  const seen = new Set();
  return arr.filter((x) => {
    const k = key(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};
