// End-to-end: real public data sources (Wikipedia, Wikidata, App Store, HN, Stack Exchange)
// + a deterministic mock LLM. Proves the guardrails work: hallucinated quotes/events
// are discarded, a wrong "novel" verdict is corrected, kill criteria are enforced.
// Needs internet. Run: npm run test:e2e
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { startMock } from './mock-llm.js';

let mock, server, base;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vos-e2e-'));

before(async () => {
  mock = await startMock();
  const port = 3900 + Math.floor(Math.random() * 90);
  base = `http://localhost:${port}`;
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: {
      ...process.env,
      PORT: String(port), DATA_DIR: dataDir,
      GROQ_API_KEY: '', GEMINI_API_KEY: '', OPENROUTER_API_KEY: '', REDDIT_CLIENT_ID: '', TAVILY_API_KEY: '',
      OLLAMA_BASE_URL: `http://localhost:${mock.port}/v1`, OLLAMA_MODEL: 'mock',
      APPSTORE_COUNTRIES: 'us,gb',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  await new Promise((resolve) => server.stdout.on('data', (d) => /running at/.test(String(d)) && resolve()));
});

after(() => {
  server?.kill();
  mock?.srv.close();
});

async function api(p, method = 'GET', body) {
  const res = await fetch(base + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data };
}
async function waitJob(id, step) {
  for (let i = 0; i < 600; i++) {
    const { data } = await api(`/api/projects/${id}`);
    if (data.job?.step === step && data.job.status !== 'running') {
      assert.equal(data.job.status, 'done', `job ${step} failed: ${data.job.error}`);
      return data;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('timeout waiting for ' + step);
}

test('full validation run', { timeout: 300000 }, async () => {
  const { data: p0 } = await api('/api/projects', 'POST', {
    pitch: 'A weekly subscription box of pre-portioned ingredients and recipes for busy professionals.',
    customer: 'Busy professionals', region: 'fr',
  });
  assert.match(p0.id, /^p_/);

  // 1. Precedent Scout
  assert.equal((await api(`/api/projects/${p0.id}/run/precedents`, 'POST', {})).status, 200);
  let p = await waitJob(p0.id, 'precedents');
  const pr = p.precedents;
  const fake = pr.items.find((i) => /Zzyzx/.test(i.name));
  assert.equal(fake.verified, false, 'fabricated company must stay unverified');
  const hf = pr.items.find((i) => i.name === 'HelloFresh');
  assert.equal(hf.verified, true);
  assert.ok(hf.timeline.some((e) => e.kind === 'founding'), 'Wikidata founding event expected');
  assert.ok(!hf.timeline.some((e) => /Martians/.test(e.quote ?? '')), 'invented event must be dropped');
  assert.ok(pr.droppedEvents >= 1);
  assert.notEqual(pr.verdict, 'novel_unproven', 'guardrail must correct a "novel" verdict when HelloFresh is in France');
  assert.ok(pr.verdictCorrected);
  assert.ok(pr.markets.length >= 2);
  assert.ok(pr.localGap?.answer && pr.localGap.reasons.length, '"why not here yet" must be stored');

  // Checkpoint 0 is enforced
  assert.equal((await api(`/api/projects/${p0.id}/precedents/acknowledge`, 'POST', {})).status, 400);
  await api(`/api/projects/${p0.id}/differentiation`, 'POST', { statement: 'We source only from local farms within 100km and target families, which HelloFresh cannot match.' });
  p = await waitJob(p0.id, 'differentiation');
  assert.ok(p.differentiation.challenge.testableClaim);
  const ack = await api(`/api/projects/${p0.id}/precedents/acknowledge`, 'POST', { founderResponse: 'Fair point on copyability; we will test willingness to pay first.' });
  assert.equal(ack.status, 200);

  // 2. Assumptions
  await api(`/api/projects/${p0.id}/run/assumptions`, 'POST', {});
  p = await waitJob(p0.id, 'assumptions');
  assert.ok(p.assumptions.length >= 4);
  // Research refused without pre-registered kill criteria
  assert.equal((await api(`/api/projects/${p0.id}/run/research`, 'POST', {})).status, 400);
  const edited = p.assumptions.map((a, i) => ({ ...a, selected: i < 2, killCriterion: i < 2 ? 'Fewer than 3 of 10 interviewees confirm it' : '' }));
  const put = await api(`/api/projects/${p0.id}/assumptions`, 'PUT', { assumptions: edited });
  assert.equal(put.data.assumptions.filter((a) => a.selected).length, 2);

  // 3. Research
  await api(`/api/projects/${p0.id}/run/research`, 'POST', {});
  p = await waitJob(p0.id, 'research');
  const st = p.research.stats;
  assert.ok(st.docsFetched > 0, 'should fetch real documents');
  assert.ok(st.discarded >= 1, 'fabricated quotes must be discarded');
  assert.ok(p.evidence.length > 0);
  assert.ok(p.evidence.every((e) => e.verified));
  assert.ok(p.evidence.filter((e) => e.signal === 'opinion').every((e) => e.strength === 'weak'), 'opinions are always weak');

  // Checkpoint 2: accept one contradicting strong item if present
  const a1 = p.assumptions.find((a) => a.selected);
  const before = p.ledger[a1.id].value;
  const target = p.evidence.find((e) => e.assumptionId === a1.id);
  const r = await api(`/api/projects/${p0.id}/evidence/${target.id}`, 'POST', { verdict: 'accepted', note: 'credible' });
  assert.notEqual(r.data.ledger[a1.id].value, before, 'accepting evidence must move confidence');

  // 4. Decision (short rationale refused)
  assert.equal((await api(`/api/projects/${p0.id}/run/decision`, 'POST', { choice: 'go', rationale: 'yes' })).status, 400);
  await api(`/api/projects/${p0.id}/run/decision`, 'POST', { choice: 'go', rationale: 'The pain is real for families and the local sourcing angle is not covered by HelloFresh in our region.' });
  p = await waitJob(p0.id, 'decision');
  assert.ok(p.decision.mismatches.some((m) => /never reviewed/.test(m.text)), 'unreviewed evidence must be flagged');
  const md = await api(`/api/projects/${p0.id}/memo.md`);
  assert.match(md.data, /# Validation memo/);
  assert.ok(p.usage.calls > 5);
});
