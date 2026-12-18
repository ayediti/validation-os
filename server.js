// Validation OS - zero-dependency Node server.
// Run: node --env-file=.env server.js   (or: npm start)
import http from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './src/config.js';
import { providersStatus, LLMUnavailable } from './src/llm.js';
import { bus, newProject, save, load, list, mutate, logger } from './src/store.js';
import { computeConfidence } from './src/confidence.js';
import { runPrecedentScout, challengeDifferentiation } from './src/agents/precedents.js';
import { mapAssumptions } from './src/agents/assumptions.js';
import { runResearch } from './src/agents/research.js';
import { runDecision, toMarkdown } from './src/agents/decision.js';
import { COUNTRY_NAMES } from './src/sources/appstore.js';
import { redditEnabled, webEnabled } from './src/sources/community.js';
import { uid, truncate } from './src/util.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const activeJobs = new Set();

// ---------------------------------------------------------------- helpers
class ApiError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}
const send = (res, status, data, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
};
async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 2_000_000) throw new ApiError(413, 'Body too large');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new ApiError(400, 'Invalid JSON body'); }
}
const str = (v, max = 2000) => truncate(String(v ?? '').trim(), max);

function withLedger(p) {
  const ledger = {};
  for (const a of p.assumptions) {
    ledger[a.id] = {
      ...computeConfidence(a, p.evidence),
      ifAllPendingAccepted: computeConfidence(a, p.evidence, { includePending: true }).value,
    };
  }
  const job = p.job?.status === 'running' && !activeJobs.has(p.id) ? { ...p.job, status: 'error', error: 'Interrupted (server restarted). Run the step again.' } : p.job;
  return { ...p, job, ledger };
}

function assertIdle(p) {
  if (p.example && config.publicDemo) throw new ApiError(403, 'This is a shared example, so it is read-only. Start your own idea to try every step.');
  if (p.job?.status === 'running' && activeJobs.has(p.id)) throw new ApiError(409, `An agent is still running (${p.job.step}). Wait for it to finish.`);
}

/** Start a background agent job; progress is streamed over SSE. */
const runCounts = new Map(); // "day|visitor" -> runs
function chargeRun(req) {
  if (!config.publicDemo) return;
  const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim();
  const day = new Date().toISOString().slice(0, 10);
  for (const who of [ip, req.headers['x-visitor']].filter(Boolean)) {
    const k = `${day}|${who}`;
    if ((runCounts.get(k) ?? 0) >= config.runsPerVisitorPerDay) {
      throw new ApiError(429, 'This free demo allows a few AI runs per visitor per day, and you have used them. The example project is still open to explore, or run it yourself from the GitHub repo.');
    }
  }
  for (const who of [ip, req.headers['x-visitor']].filter(Boolean)) { const k = `${day}|${who}`; runCounts.set(k, (runCounts.get(k) ?? 0) + 1); }
  if (runCounts.size > 20000) runCounts.clear();
}

const requestCtx = new AsyncLocalStorage(); // current HTTP request, for per-visitor limits

async function startJob(id, step, fn) {
  const p = await load(id);
  if (!p) throw new ApiError(404, 'Project not found');
  assertIdle(p);
  const req = requestCtx.getStore();
  if (req) chargeRun(req);
  if (!config.providers.length) throw new ApiError(503, 'No free LLM provider configured. Add GROQ_API_KEY or GEMINI_API_KEY to .env (see .env.example), then restart.');
  p.job = { step, status: 'running', startedAt: new Date().toISOString() };
  await save(p);
  activeJobs.add(id);
  (async () => {
    const working = await load(id);
    const log = logger(working);
    const ctx = { log, usage: working.usage };
    const t0 = Date.now();
    const before = { calls: working.usage.calls, tokens: working.usage.promptTokens + working.usage.completionTokens };
    try {
      await fn(working, ctx);
      const ms = Date.now() - t0;
      working.timings[step] = { ms, calls: working.usage.calls - before.calls, tokens: working.usage.promptTokens + working.usage.completionTokens - before.tokens };
      working.job = { step, status: 'done', finishedAt: new Date().toISOString(), ms };
      log('system', `${step} finished in ${(ms / 1000).toFixed(1)}s`);
    } catch (err) {
      console.error(`[job ${step}]`, err);
      const quota = err instanceof LLMUnavailable || /rate-limit|429|quota/i.test(err.message);
      working.job = { step, status: 'error', error: quota ? 'The free AI quota is used up for now. Please try again in a little while, or open the example project.' : err.message };
      log('system', err.message, 'error');
    } finally {
      try {
        await save(working);
      } catch (err) {
        console.error('[job] could not save project', err);
        working.job = { step, status: 'error', error: 'Could not save results: ' + err.message };
      }
      activeJobs.delete(id); // only after the final state is on disk
      bus.emit(id, { type: 'job', job: working.job });
    }
  })().catch((err) => console.error('[job] unexpected', err));
  return { started: step };
}

// ---------------------------------------------------------------- routes
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  routes.push({ method, re, keys, handler });
};

route('GET', '/api/health', async () => ({
  ok: true,
  providers: providersStatus(),
  sources: { hackernews: true, stackexchange: true, wikipedia: true, wikidata: true, appstore: true, reddit: redditEnabled(), web: webEnabled() },
  countries: COUNTRY_NAMES,
  appStoreCountries: config.appStoreCountries,
}));

route('GET', '/api/projects', async ({ req }) => {
  const all = await list();
  if (!config.publicDemo) return all;
  const me = req.headers['x-visitor'];
  return all.filter((p) => p.example || (me && p.owner === me));
});

route('POST', '/api/projects', async ({ req, body }) => {
  const pitch = str(body.pitch, 600);
  if (pitch.length < 15) throw new ApiError(400, 'Describe the idea in at least one full sentence.');
  const region = str(body.region, 2).toLowerCase();
  if (!COUNTRY_NAMES[region]) throw new ApiError(400, 'Pick a target market.');
  const p = newProject({
    pitch,
    customer: str(body.customer, 300),
    problem: str(body.problem, 500),
    businessModel: str(body.businessModel, 300),
    region,
    regionName: COUNTRY_NAMES[region],
  });
  p.owner = str(req.headers['x-visitor'] ?? '', 64) || null;
  await save(p);
  return withLedger(p);
});

route('GET', '/api/projects/:id', async ({ params }) => {
  const p = await load(params.id);
  if (!p) throw new ApiError(404, 'Project not found');
  return withLedger(p);
});

route('GET', '/api/projects/:id/memo.md', async ({ params, res }) => {
  const p = await load(params.id);
  if (!p) throw new ApiError(404, 'Project not found');
  res.writeHead(200, {
    'Content-Type': 'text/markdown; charset=utf-8',
    'Content-Disposition': `attachment; filename="validation-memo-${p.id}.md"`,
  });
  res.end(toMarkdown(p));
  return undefined;
});

route('GET', '/api/projects/:id/export.json', async ({ params }) => {
  const p = await load(params.id);
  if (!p) throw new ApiError(404, 'Project not found');
  return withLedger(p);
});

// --- Step 1: Precedent Scout
route('POST', '/api/projects/:id/run/precedents', async ({ params }) =>
  startJob(params.id, 'precedents', async (p, ctx) => {
    p.precedents = await runPrecedentScout(p, ctx);
    // Keep the founder's own words; only the agent's challenge is reset (it was based on the old scan).
    p.differentiation = p.differentiation?.statement ? { statement: p.differentiation.statement, challenge: null, testableClaim: null, founderResponse: p.differentiation.founderResponse ?? '', acknowledgedAt: null } : null;
    p.stage = 'precedents';
  }));

// --- Checkpoint 0: founder's differentiation, challenged by the agent
route('POST', '/api/projects/:id/differentiation', async ({ params, body }) => {
  const statement = str(body.statement, 1500);
  if (statement.length < 30) throw new ApiError(400, 'Write at least a couple of sentences: why will you win against the players above?');
  return startJob(params.id, 'differentiation', async (p, ctx) => {
    if (!p.precedents) throw new Error('Finish step 2 (Been done?) first.');
    const challenge = await challengeDifferentiation(p, statement, ctx);
    p.differentiation = { statement, challenge, testableClaim: challenge.testableClaim, founderResponse: '', acknowledgedAt: null };
  });
});

route('POST', '/api/projects/:id/precedents/acknowledge', async ({ params, body }) =>
  mutate(params.id, (p) => {
    assertIdle(p);
    if (!p.precedents) throw new ApiError(400, 'Finish step 2 (Been done?) first.');
    const needsDiff = ['already_solved', 'crowded_with_gaps'].includes(p.precedents.verdict);
    if (needsDiff && !p.differentiation?.statement) {
      throw new ApiError(400, 'This market already has players. Write your differentiation and read the challenge before moving on.');
    }
    if (p.differentiation) p.differentiation.founderResponse = str(body.founderResponse, 1500);
    if (needsDiff && p.differentiation && (p.differentiation.founderResponse ?? '').length < 15) {
      throw new ApiError(400, 'Answer the challenge in a sentence or two. It goes into your memo.');
    }
    p.differentiation = p.differentiation ?? { statement: str(body.founderResponse, 1500) };
    p.differentiation.acknowledgedAt = new Date().toISOString();
    p.stage = 'assumptions';
    logger(p)('founder', `Acknowledged precedents (verdict: ${p.precedents.verdict}) and continued.`);
    return withLedger(p);
  }));

// --- Step 2: assumption map
route('POST', '/api/projects/:id/run/assumptions', async ({ params }) =>
  startJob(params.id, 'assumptions', async (p, ctx) => {
    p.assumptions = await mapAssumptions(p, ctx);
    p.evidence = [];
    p.skeptics = {};
    p.decision = null;
    p.stage = 'assumptions';
  }));

// --- Checkpoint 1: founder edits / ranks / pre-registers kill criteria
route('PUT', '/api/projects/:id/assumptions', async ({ params, body }) =>
  mutate(params.id, (p) => {
    assertIdle(p);
    const incoming = Array.isArray(body.assumptions) ? body.assumptions : [];
    const old = new Map(p.assumptions.map((a) => [a.id, a]));
    p.assumptions = incoming.slice(0, 20).map((x) => {
      const prev = old.get(x.id);
      const statement = str(x.statement, 300);
      const a = {
        ...(prev ?? { id: uid('a_'), origin: 'founder', category: 'desirability', impact: 3, uncertainty: 3, whyRisky: '', suggestedKillCriterion: '', evidenceNeeded: '', fromPrecedent: '' }),
        statement,
        category: ['desirability', 'viability', 'feasibility', 'differentiation'].includes(x.category) ? x.category : prev?.category ?? 'desirability',
        impact: Math.max(1, Math.min(5, Number(x.impact) || prev?.impact || 3)),
        uncertainty: Math.max(1, Math.min(5, Number(x.uncertainty) || prev?.uncertainty || 3)),
        killCriterion: str(x.killCriterion, 300),
        prior: Math.max(5, Math.min(95, Number(x.prior) || 50)),
        killThreshold: Math.max(5, Math.min(90, Number(x.killThreshold) || 30)),
        selected: Boolean(x.selected),
      };
      a.risk = a.impact * a.uncertainty;
      a.edited = Boolean(prev && prev.statement !== statement) || prev?.edited || false;
      return a;
    }).filter((a) => a.statement.length >= 8);
    const ids = new Set(p.assumptions.map((a) => a.id));
    p.evidence = p.evidence.filter((e) => ids.has(e.assumptionId));
    return withLedger(p);
  }));

route('PUT', '/api/projects/:id/interviews', async ({ params, body }) =>
  mutate(params.id, (p) => {
    assertIdle(p);
    p.interviews = (Array.isArray(body.interviews) ? body.interviews : []).slice(0, 15).map((iv) => ({
      id: /^[a-z0-9_]{3,20}$/i.test(iv.id ?? '') ? iv.id : uid('iv'),
      title: str(iv.title, 120) || 'Interview',
      date: str(iv.date, 10) || null,
      text: str(iv.text, 30000),
    })).filter((iv) => iv.text.length > 50);
    return withLedger(p);
  }));

// --- Step 3: research swarm (requires pre-registered kill criteria)
route('POST', '/api/projects/:id/run/research', async ({ params }) => {
  const p = await load(params.id);
  if (!p) throw new ApiError(404, 'Project not found');
  const sel = p.assumptions.filter((a) => a.selected);
  if (!sel.length) throw new ApiError(400, 'Select at least one assumption to test.');
  if (sel.length > config.limits.maxResearchAssumptions) throw new ApiError(400, `Select at most ${config.limits.maxResearchAssumptions} assumptions. Focus on the riskiest.`);
  const missing = sel.filter((a) => (a.killCriterion ?? '').length < 8);
  if (missing.length) throw new ApiError(400, `Add a "drop if" rule to every ticked assumption before seeing evidence (missing for ${missing.length}). This stops you from moving the goalposts later.`);
  return startJob(params.id, 'research', async (w, ctx) => {
    const r = await runResearch(w, ctx);
    w.evidence = r.evidence;
    w.skeptics = r.skeptics;
    w.research = { runAt: new Date().toISOString(), stats: r.stats, plans: r.plans };
    w.decision = null;
    w.stage = 'evidence';
  });
});

// --- Checkpoint 2: founder judges each evidence item
route('POST', '/api/projects/:id/evidence/:eid', async ({ params, body }) =>
  mutate(params.id, (p) => {
    assertIdle(p);
    const e = p.evidence.find((x) => x.id === params.eid);
    if (!e) throw new ApiError(404, 'Evidence not found');
    const v = body.verdict;
    if (!['accepted', 'rejected', null].includes(v)) throw new ApiError(400, 'verdict must be accepted, rejected or null');
    e.founderVerdict = v;
    if (body.note !== undefined) e.founderNote = str(body.note, 500);
    if (['supports', 'contradicts'].includes(body.stance) && body.stance !== e.stance) {
      e.originalStance ??= e.stance;
      e.stance = body.stance; // founder re-reads the quote differently: their call, logged
    }
    return withLedger(p);
  }));

// --- Checkpoint 3: founder decides; agent checks consistency & writes memo
route('POST', '/api/projects/:id/run/decision', async ({ params, body }) => {
  const choice = body.choice;
  const rationale = str(body.rationale, 3000);
  if (!['go', 'pivot', 'kill'].includes(choice)) throw new ApiError(400, 'Choose GO, PIVOT or STOP.');
  if (rationale.length < 40) throw new ApiError(400, 'Explain your decision in your own words (at least a few sentences). The agent will not write it for you.');
  return startJob(params.id, 'decision', async (p, ctx) => {
    p.decision = await runDecision(p, { choice, rationale }, ctx);
    p.stage = 'decision';
  });
});

// --- Live progress (Server-Sent Events)
route('GET', '/api/projects/:id/events', async ({ params, req, res }) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write(': connected\n\n');
  const onEvent = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  bus.on(params.id, onEvent);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => {
    clearInterval(ping);
    bus.off(params.id, onEvent);
  });
  return undefined;
});

// ---------------------------------------------------------------- static
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
async function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.resolve(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'Forbidden' });
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch {
    // SPA fallback
    const data = await fs.readFile(path.join(PUBLIC, 'index.html'));
    res.writeHead(200, { 'Content-Type': TYPES['.html'] });
    res.end(data);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res);
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = url.pathname.match(r.re);
    if (!m) continue;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    try {
      const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {};
      const out = await requestCtx.run(req, () => r.handler({ req, res, params, body, query: url.searchParams }));
      if (out !== undefined) send(res, 200, out);
    } catch (err) {
      const status = err.status ?? 500;
      if (status >= 500) console.error(err);
      if (!res.headersSent) send(res, status, { error: err.message });
    }
    return;
  }
  send(res, 404, { error: 'Not found' });
});

process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

// Ship-with example projects (examples/*.json): copied into the data folder at boot, so a fresh
// hosted instance always has something to explore without spending any model quota.
async function seedExamples() {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'examples');
  let files = [];
  try { files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')); } catch { return; }
  for (const f of files) {
    try {
      const p = JSON.parse(await fs.readFile(path.join(dir, f), 'utf8'));
      if (await load(p.id)) continue;
      p.example = true;
      p.owner = null;
      if (p.job?.status === 'running') p.job = null;
      await save(p);
    } catch (err) { console.error('[examples] could not load', f, err.message); }
  }
}
await seedExamples();

server.listen(config.port, () => {
  const prov = config.providers.map((p) => `${p.id}:${p.model}`).join(', ') || 'NONE (add a free key to .env)';
  console.log(`\n  Validation OS running at http://localhost:${config.port}`);
  console.log(`  LLM providers (in fallback order): ${prov}`);
  console.log(`  Optional sources: reddit=${redditEnabled()} web=${webEnabled()}\n`);
});
