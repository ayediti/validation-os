// RESEARCH SWARM
// For each assumption the founder selected:
//   1. Query planner (LLM): confirming AND disconfirming searches, per source.
//   2. Collectors (code): Hacker News, Stack Exchange, founder interviews, + Reddit/web if keys exist.
//   3. Evidence extractor (LLM): verbatim quotes, stance, signal type.
//   4. Strength rule (code): only behaviour (past actions, money, workarounds, churn) is "strong";
//      opinions, compliments and hypotheticals are always "weak", whatever the model thinks.
//   5. Verifier (code): quote must exist in the fetched document, or it is discarded and counted.
//   6. Skeptic (LLM): strongest case against, blind spots of the sources, next interview question.
import { config } from '../config.js';
import { chat, requireKeys } from '../llm.js';
import { hackerNews, stackExchange, reddit, webSearch, redditEnabled, webEnabled, SE_SITES } from '../sources/community.js';
import { COUNTRY_NAMES } from '../sources/appstore.js';
import { pool, verifyQuote, uniqBy, uid, asArray, truncate } from '../util.js';

export const SIGNALS = {
  past_behavior: 'strong', money_spent: 'strong', workaround: 'strong', churn: 'strong', active_search: 'strong', statistic: 'strong',
  complaint: 'weak', opinion: 'weak', hypothetical: 'weak', compliment: 'weak', expert_claim: 'weak', leading_question: 'weak',
};
const STANCES = ['supports', 'contradicts', 'neutral'];

async function planQueries(project, assumptions, ctx) {
  const extra = [redditEnabled() && '"reddit": ["2 Reddit search queries"]', webEnabled() && '"web": ["2 web search queries"]'].filter(Boolean);
  const out = await chat({
    agent: 'research.plan',
    usage: ctx.usage,
    log: (m) => ctx.log('research', m, 'warn'),
    temperature: 0.3,
    maxTokens: 2400,
    system: `You plan evidence searches to TEST startup assumptions, not to confirm them.
Search engines here are keyword-based and require EVERY word to match: queries must be 2-3 words, nouns/verbs only, phrased the way real users talk (e.g. "anki exam", "flashcards cancel subscription", "quizlet paid"). Long questions return nothing. Naming known products is good: people complain about and praise products by name.
For each assumption produce queries that could CONFIRM it and queries that could DISPROVE it.`,
    user: `Idea: ${project.idea.pitch}
Market: ${project.idea.regionName || COUNTRY_NAMES[project.idea.region] || project.idea.region}
Known players: ${(project.precedents?.items ?? []).slice(0, 5).map((p) => p.name).join(', ') || 'n/a'}

ASSUMPTIONS:
${assumptions.map((a) => `[${a.id}] ${a.statement}`).join('\n')}

Stack Exchange sites you may use: ${SE_SITES.join(', ')}

Return JSON:
{
  "plans": [
    {
      "assumptionId": "id from the list",
      "hnConfirm": ["3 queries, 2-3 words each"],
      "hnDisconfirm": ["3 queries, 2-3 words each"],
      "seSites": ["1-2 relevant sites from the list"],
      "seQueries": ["2 queries, 2-3 words each"]${extra.length ? ',\n      ' + extra.join(',\n      ') : ''}
    }
  ]
}`,
    validate: (o) => {
      const e = requireKeys({ plans: 'array' })(o);
      if (e) return e;
      const ids = new Set(assumptions.map((a) => a.id));
      if (!o.plans.some((p) => ids.has(p.assumptionId))) return 'assumptionId values must match the ids given in brackets';
      return null;
    },
  });
  const byId = new Map(asArray(out.plans).map((p) => [p.assumptionId, p]));
  return assumptions.map((a) => {
    const p = byId.get(a.id) ?? {};
    const short = (qs) => asArray(qs).filter((q) => typeof q === 'string' && q.trim()).slice(0, 3).map((q) => q.trim().replace(/[?"']/g, '').split(/\s+/).slice(0, 4).join(' '));
    return {
      assumption: a,
      hnConfirm: short(p.hnConfirm),
      hnDisconfirm: short(p.hnDisconfirm),
      seSites: asArray(p.seSites).filter((s) => SE_SITES.includes(s)).slice(0, 2),
      seQueries: short(p.seQueries),
      reddit: short(p.reddit),
      web: short(p.web),
    };
  });
}

function interviewDocs(project) {
  const docs = [];
  for (const iv of project.interviews ?? []) {
    const text = String(iv.text ?? '');
    // split on blank lines / speaker turns into ~800-char chunks
    const parts = text.split(/\n\s*\n|(?=\n[A-Z][\w ]{0,20}:)/);
    let buf = '';
    let n = 0;
    const flush = () => {
      if (buf.trim().length > 40) docs.push({ id: `iv-${iv.id}-${n++}`, type: 'interview', url: null, title: `Interview: ${iv.title || 'untitled'}`, date: iv.date ?? null, text: buf.trim() });
      buf = '';
    };
    for (const part of parts) {
      if ((buf + part).length > 800) flush();
      buf += (buf ? '\n' : '') + part;
    }
    flush();
  }
  return docs;
}

async function collect(plan, ctx) {
  const tasks = [];
  for (const [qs, intent] of [[plan.hnConfirm, 'confirm'], [plan.hnDisconfirm, 'disconfirm']]) {
    for (const q of qs) {
      tasks.push(() => hackerNews(q, 'comment', 8).then((d) => d.map((x) => ({ ...x, intent }))));
      tasks.push(() => hackerNews(q, 'story', 3).then((d) => d.filter((x) => x.text.length > 120).map((x) => ({ ...x, intent }))));
    }
  }
  for (const site of plan.seSites) for (const q of plan.seQueries) tasks.push(() => stackExchange(q, site, 4));
  for (const q of plan.reddit) tasks.push(() => reddit(q, 6));
  for (const q of plan.web) tasks.push(() => webSearch(q, 5));
  const res = await pool(tasks, 3, (t) => t());
  const failed = res.filter((r) => !r.ok).length;
  if (failed) ctx.log('research', `${failed} source request(s) failed and were skipped`, 'warn');
  const docs = uniqBy(res.filter((r) => r.ok).flatMap((r) => r.value), (d) => d.id);
  // keep a balance between confirming and disconfirming searches
  const confirm = docs.filter((d) => d.intent === 'confirm');
  const disconfirm = docs.filter((d) => d.intent === 'disconfirm');
  const other = docs.filter((d) => !d.intent);
  const cap = config.limits.docsPerAssumption;
  const out = [];
  while (out.length < cap && (confirm.length || disconfirm.length || other.length)) {
    for (const bucket of [disconfirm, confirm, other]) if (bucket.length && out.length < cap) out.push(bucket.shift());
  }
  return out;
}

async function extractBatch(assumption, idea, docs, ctx) {
  const out = await chat({
    agent: 'research.extract',
    usage: ctx.usage,
    log: (m) => ctx.log('research', m, 'warn'),
    temperature: 0.1,
    maxTokens: 2200,
    system: `You are an evidence analyst. You read raw documents and extract ONLY passages that bear on a specific startup assumption.
Rules:
- "quote" must be copied VERBATIM from the document (max 45 words). Do not paraphrase, do not fix grammar.
- Evidence is rarely about the exact assumption. Also extract INDIRECT evidence about the same kind of customer, the same behaviour,
  the same willingness to pay, or how people use/pay for/abandon EXISTING alternatives. Mark it "relevance": "proxy".
  Use "relevance": "direct" only when the passage is about exactly the assumption's customer and claim.
- Skip documents that have nothing to do with the customer, behaviour or alternatives. Expect roughly one item for every 2-3 documents.
- "stance": supports | contradicts | neutral, relative to the assumption as written.
- "signal": what kind of evidence it is:
  past_behavior (they did something), money_spent (paid / budget), workaround (built a hack to solve it), churn (stopped using / cancelled),
  active_search (looking for a solution), statistic (a number with a source), complaint (pain stated without action),
  opinion, hypothetical ("I would…"), compliment, expert_claim, leading_question (interviewer pushed the answer).`,
    user: `Idea: ${idea.pitch}
ASSUMPTION: "${assumption.statement}"

DOCUMENTS:
${docs.map((d) => `<doc id="${d.id}" source="${d.type}">\n${d.text}\n</doc>`).join('\n')}

Return JSON: { "items": [ { "docId": "", "quote": "", "stance": "", "signal": "", "relevance": "direct | proxy", "rationale": "one sentence: why this matters for the assumption (for proxies: what it is a proxy for)" } ] }`,
    validate: requireKeys({ items: 'array' }),
  });
  return asArray(out.items);
}

async function skeptic(assumption, idea, evidence, ctx) {
  const lines = evidence.map((e) => `- (${e.stance}, ${e.strength}, ${e.signal}, ${e.sourceType}) "${truncate(e.quote, 200)}"`);
  return chat({
    agent: 'skeptic',
    usage: ctx.usage,
    log: (m) => ctx.log('skeptic', m, 'warn'),
    temperature: 0.4,
    maxTokens: 1000,
    system: `You are the founder's designated skeptic. Your job is to argue AGAINST the assumption, using the evidence and its gaps.
Be specific and fair. You do not decide anything.`,
    user: `Idea: ${idea.pitch}
ASSUMPTION: "${assumption.statement}"
Founder's kill criterion: ${assumption.killCriterion || 'not set'}

EVIDENCE COLLECTED (${evidence.length}):
${lines.join('\n') || '- none found'}

Return JSON:
{
  "counterCase": "the strongest 2-3 sentence case that this assumption is false",
  "sourceBias": "who is over/under-represented in these sources (e.g. developers on Hacker News vs the real target customer)",
  "missingEvidence": "what evidence is absent that a careful investor would want",
  "interviewQuestion": "one question about the customer's PAST behaviour that would test this (no hypotheticals, no pitching)"
}`,
    validate: requireKeys({ counterCase: 'string', interviewQuestion: 'string' }),
  });
}

export async function runResearch(project, ctx) {
  const selected = project.assumptions.filter((a) => a.selected).slice(0, config.limits.maxResearchAssumptions);
  if (!selected.length) throw Object.assign(new Error('Select at least one assumption to research.'), { status: 400 });
  ctx.log('research', `Planning confirming and disconfirming searches for ${selected.length} assumption(s)…`);
  const plans = await planQueries(project, selected, ctx);
  const ivDocs = interviewDocs(project);
  if (ivDocs.length) ctx.log('research', `Including ${ivDocs.length} chunk(s) from ${project.interviews.length} founder interview(s).`);

  const stats = { docsFetched: 0, candidates: 0, verified: 0, discarded: 0, downgraded: 0, bySource: {} };
  const evidence = [];
  const skeptics = {};
  // Sequential per assumption keeps free-tier token-per-minute limits happy.
  for (const plan of plans) {
    const a = plan.assumption;
    ctx.log('research', `[${a.statement.slice(0, 60)}…] collecting from ${['Hacker News', plan.seSites.length && 'Stack Exchange', plan.reddit.length && 'Reddit', plan.web.length && 'web', ivDocs.length && 'interviews'].filter(Boolean).join(', ')}`);
    const docs = [...(await collect(plan, ctx)), ...ivDocs.slice(0, 12)];
    stats.docsFetched += docs.length;
    const docMap = new Map(docs.map((d) => [d.id, d]));
    const batches = [];
    for (let i = 0; i < docs.length; i += 8) batches.push(docs.slice(i, i + 8));
    const results = await pool(batches, 1, (b) => extractBatch(a, project.idea, b, ctx));
    const found = [];
    for (const r of results) {
      if (!r.ok) {
        ctx.log('research', `An extraction batch failed: ${r.error?.message ?? r.error}`, 'warn');
        continue;
      }
      for (const it of r.value) {
        stats.candidates++;
        const doc = docMap.get(it.docId);
        const v = doc ? verifyQuote(it.quote ?? '', doc.text) : { ok: false };
        if (!v.ok) {
          stats.discarded++;
          continue;
        }
        const signal = SIGNALS[it.signal] ? it.signal : 'opinion';
        const strength = SIGNALS[signal];
        const stance = STANCES.includes(it.stance) ? it.stance : 'neutral';
        if (stance === 'neutral') continue;
        stats.verified++;
        stats.bySource[doc.type] = (stats.bySource[doc.type] ?? 0) + 1;
        found.push({
          id: uid('e_'),
          assumptionId: a.id,
          quote: it.quote.trim(),
          stance,
          signal,
          strength,
          relevance: it.relevance === 'direct' ? 'direct' : 'proxy',
          rationale: it.rationale ?? '',
          sourceType: doc.type,
          source: { url: doc.url, title: doc.title, date: doc.date },
          context: truncate(doc.text, 700),
          foundBy: doc.intent ?? null,
          verified: true,
          verifyMethod: v.method,
          founderVerdict: null,
          founderNote: '',
        });
      }
    }
    const deduped = uniqBy(found, (e) => e.quote.toLowerCase().slice(0, 80));
    evidence.push(...deduped);
    ctx.log('research', `→ ${deduped.length} verified evidence item(s) (${deduped.filter((e) => e.stance === 'contradicts').length} against).`);
    try {
      skeptics[a.id] = await skeptic(a, project.idea, deduped, ctx);
    } catch (err) {
      ctx.log('skeptic', `Skeptic failed for one assumption: ${err.message}`, 'warn');
    }
  }
  if (stats.discarded) ctx.log('verifier', `Discarded ${stats.discarded} quote(s) the model produced that do not exist in the source documents.`, 'warn');
  return { evidence, skeptics, stats, plans: plans.map((p) => ({ assumptionId: p.assumption.id, ...p, assumption: undefined })) };
}
