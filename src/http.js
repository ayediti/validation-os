// Polite HTTP client for public APIs: honest User-Agent, per-host throttling,
// timeouts, retries and an on-disk cache so runs are fast, cheap and replayable.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { hash, sleep } from './util.js';

const CACHE_DIR = path.join(config.dataDir, 'cache', 'http');
const DEFAULT_TTL = 7 * 24 * 3600 * 1000;

// Minimum spacing between requests to the same host (ms).
const HOST_GAP = {
  'itunes.apple.com': 3200, // Apple asks for ~20 calls / minute
  'hn.algolia.com': 150,
  'api.stackexchange.com': 250,
  'en.wikipedia.org': 350,
  'www.wikidata.org': 250,
  'oauth.reddit.com': 1100,
};
const lastHit = new Map();
const hostQueue = new Map();

async function throttle(host) {
  const gap = HOST_GAP[host] ?? 100;
  const prev = hostQueue.get(host) ?? Promise.resolve();
  const next = prev.then(async () => {
    const wait = (lastHit.get(host) ?? 0) + gap - Date.now();
    if (wait > 0) await sleep(wait);
    lastHit.set(host, Date.now());
  });
  hostQueue.set(host, next.catch(() => {}));
  return next;
}

async function readCache(key, ttl) {
  try {
    const raw = await fs.readFile(path.join(CACHE_DIR, key + '.json'), 'utf8');
    const entry = JSON.parse(raw);
    if (Date.now() - entry.t < ttl) return entry;
  } catch { /* miss */ }
  return null;
}

async function writeCache(key, data) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  await fs.writeFile(path.join(CACHE_DIR, key + '.json'), JSON.stringify({ t: Date.now(), data }));
}

export class HttpError extends Error {
  constructor(status, url, body) {
    super(`HTTP ${status} for ${url.split('?')[0]}`);
    this.status = status;
    this.body = body;
  }
}

/**
 * GET/POST returning parsed JSON (or text with `as: 'text'`).
 * opts: { method, headers, body, ttl, timeout, retries, as, noCache }
 */
export async function fetchJSON(url, opts = {}) {
  const { method = 'GET', headers = {}, body, ttl = DEFAULT_TTL, timeout = 20000, retries = 3, as = 'json', noCache = false } = opts;
  const key = hash(method + ' ' + url + ' ' + (body ? JSON.stringify(body) : ''));
  if (!noCache && method === 'GET') {
    const hit = await readCache(key, ttl);
    if (hit) return hit.data;
  }
  const host = new URL(url).host;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    await throttle(host);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, {
        method,
        headers: { 'User-Agent': config.userAgent, Accept: 'application/json', ...headers },
        body: body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const err = new HttpError(res.status, url, text.slice(0, 300));
        if (res.status === 429 || res.status >= 500) {
          lastErr = err;
          const ra = Number(res.headers.get('retry-after'));
          const wait = ra > 0 && ra <= 30 ? ra * 1000 : (res.status === 429 ? 2500 : 800) * 2 ** attempt;
          // slow this host down for everyone
          lastHit.set(host, Date.now() + wait);
          await sleep(wait);
          continue;
        }
        throw err;
      }
      const data = as === 'text' ? text : JSON.parse(text.trim() || 'null');
      if (!noCache && method === 'GET') await writeCache(key, data);
      return data;
    } catch (err) {
      lastErr = err;
      if (err instanceof HttpError && err.status < 500 && err.status !== 429) throw err;
      if (attempt === retries) break;
      await sleep(600 * 2 ** attempt);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}
