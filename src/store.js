// File-based project store (one JSON file per project) + live event bus for SSE.
import fs from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { uid } from './util.js';
import { emptyUsage } from './llm.js';

const DIR = path.join(config.dataDir, 'projects');
export const bus = new EventEmitter();
bus.setMaxListeners(100);

const locks = new Map();

export function newProject(idea) {
  return {
    id: uid('p_'),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    idea, // { pitch, customer, problem, region, regionName, businessModel }
    stage: 'precedents',
    job: null, // { step, status: running|done|error, startedAt, error }
    precedents: null,
    differentiation: null, // { statement, challenges, founderResponse, acknowledgedAt, overridden }
    assumptions: [],
    interviews: [],
    evidence: [],
    research: null, // { runAt, docsFetched, discardedQuotes, sources }
    decision: null,
    memo: null,
    usage: emptyUsage(),
    timings: {},
    log: [],
  };
}

export async function save(p) {
  await fs.mkdir(DIR, { recursive: true });
  p.updatedAt = new Date().toISOString();
  const file = path.join(DIR, p.id + '.json');
  const tmp = file + '.' + process.pid + '.' + Math.random().toString(36).slice(2, 7) + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(p, null, 2));
  // Windows: rename fails with EPERM/EBUSY while a reader holds the file. Retry briefly.
  for (let i = 0; ; i++) {
    try {
      await fs.rename(tmp, file);
      break;
    } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(err.code) || i >= 8) {
        await fs.rm(tmp, { force: true });
        throw err;
      }
      await new Promise((r) => setTimeout(r, 25 * (i + 1)));
    }
  }
  bus.emit(p.id, { type: 'project', updatedAt: p.updatedAt });
  return p;
}

export async function load(id) {
  if (!/^p_[a-f0-9]+$/.test(id)) return null;
  try {
    return JSON.parse(await fs.readFile(path.join(DIR, id + '.json'), 'utf8'));
  } catch {
    return null;
  }
}

export async function list() {
  await fs.mkdir(DIR, { recursive: true });
  const files = (await fs.readdir(DIR)).filter((f) => f.endsWith('.json'));
  const out = [];
  for (const f of files) {
    try {
      const p = JSON.parse(await fs.readFile(path.join(DIR, f), 'utf8'));
      out.push({ id: p.id, pitch: p.idea?.pitch, stage: p.stage, updatedAt: p.updatedAt, verdict: p.precedents?.verdict ?? null, owner: p.owner ?? null, example: Boolean(p.example) });
    } catch { /* skip corrupt */ }
  }
  return out.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
}

/** Serialise mutations per project: mutate(id, fn) loads, applies fn, saves. */
export async function mutate(id, fn) {
  const prev = locks.get(id) ?? Promise.resolve();
  let release;
  const mine = new Promise((r) => (release = r));
  locks.set(id, prev.then(() => mine));
  await prev;
  try {
    const p = await load(id);
    if (!p) throw Object.assign(new Error('Project not found'), { status: 404 });
    const r = await fn(p);
    await save(p);
    return r === undefined ? p : r;
  } finally {
    release();
  }
}

/** Append a log line and broadcast it. */
export function logger(p) {
  return (agent, msg, level = 'info') => {
    const line = { t: new Date().toISOString(), agent, msg, level };
    p.log.push(line);
    if (p.log.length > 400) p.log.splice(0, p.log.length - 400);
    bus.emit(p.id, { type: 'log', ...line });
  };
}
