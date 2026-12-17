// PRECEDENT SCOUT
// "Has this been done? Where? What did the journey look like? Is my idea naive?"
//
// 1. Concept agent (LLM): abstract the business model, propose candidate precedents
//    worldwide (direct competitors, same model in other markets, adjacent, graveyard).
// 2. Verifier (code): every candidate is checked against Wikipedia/Wikidata and the
//    App Store. Unverifiable candidates are kept but labelled "model memory - unverified".
// 3. Market scan (code): App Store search in N countries => who is live where, with traction.
// 4. Journey agent (LLM): builds a dated timeline for the nearest precedents, ONLY from
//    fetched Wikipedia text; every event must carry a quote that the code finds in the source.
//    Structured events (founding, revenue, headcount, first app release) come straight from data.
// 5. Verdict agent (LLM) + rule guardrail: already_solved | crowded_with_gaps |
//    proven_elsewhere | novel_unproven. The founder then has to answer.
import { config } from '../config.js';
import { chat, requireKeys } from '../llm.js';
import { findCompanyPage, wikidataFacts, pageText } from '../sources/wikipedia.js';
import { searchApps, findAppByName, COUNTRY_NAMES } from '../sources/appstore.js';
import { hnLaunches } from '../sources/community.js';
import { pool, verifyQuote, uniqBy, normalize, truncate, asArray } from '../util.js';

const RELATIONS = ['direct_competitor', 'same_model_other_market', 'adjacent', 'failed_attempt'];
const VERDICTS = ['already_solved', 'crowded_with_gaps', 'proven_elsewhere', 'novel_unproven'];

function ideaBlock(idea) {
  return [
    `Pitch: ${idea.pitch}`,
    idea.customer && `Target customer: ${idea.customer}`,
    idea.problem && `Problem: ${idea.problem}`,
    idea.businessModel && `Business model: ${idea.businessModel}`,
    `Target market: ${idea.regionName || COUNTRY_NAMES[idea.region] || idea.region}`,
  ].filter(Boolean).join('\n');
}

async function conceptAgent(idea, ctx) {
  return chat({
    agent: 'scout.concept',
    usage: ctx.usage,
    log: (m) => ctx.log('scout', m, 'warn'),
    temperature: 0.3,
    maxTokens: 2200,
    system: `You are a venture analyst who knows startups in every country (US, Europe, India, China, LATAM, Africa, SEA).
Given a founder's idea, you find the closest EXISTING companies anywhere in the world, including ones that failed.
Be honest and specific: use real company names only. If the idea is an obvious copy of a famous company, say so by listing it.
Method:
1. Identify WHO PAYS (e.g. the shop owner for a merchant SaaS, not the end consumer) and the core job the product does for them.
2. Split the idea into its components (e.g. "ordering channel", "credit ledger", "delivery") and find companies built around each component.
3. Prefer startups that do the SAME job for the SAME payer, even if small or regional, over famous companies that are only loosely related.
4. Always look for players headquartered in the target market itself, and for the same model in comparable emerging or developed markets.`,
    user: `${ideaBlock(idea)}

Return JSON:
{
  "concept": "the business model in one neutral sentence, no brand names",
  "payer": "who pays",
  "category": "short industry label",
  "appStoreTerms": ["2-3 App Store search terms that would find apps doing THIS job for THIS payer: 2-3 words, generic, MOST SPECIFIC FIRST, never a platform or brand name (no 'WhatsApp', 'Instagram'); e.g. 'shop credit ledger' rather than 'grocery delivery'"],
  "candidates": [
    {
      "name": "exact company/product name as written on Wikipedia",
      "country": "ISO-2 code of HQ (e.g. us, fr, in, br, cn)",
      "relation": "one of ${RELATIONS.join(' | ')}",
      "similarity": 1-5 (5 = same product for same customer),
      "operatesInTargetMarket": true | false | null,
      "why": "one sentence: what makes it close"
    }
  ]
}
Give 10 to 12 candidates. Include: at least 2 players headquartered in or operating in the target market, the same model in at least 3 OTHER countries, the global leader if one exists, and at least one failed or shut-down attempt if you know one. Similarity 5 is reserved for the same job for the same payer.`,
    validate: (o) => {
      const e = requireKeys({ concept: 'string', appStoreTerms: 'array', candidates: 'array' })(o);
      if (e) return e;
      if (o.candidates.length < 3) return 'Give at least 3 candidates';
      return null;
    },
  });
}

async function verifyCandidate(c, ctx) {
  const out = {
    name: String(c.name ?? '').trim(),
    country: String(c.country ?? '').toLowerCase().slice(0, 2),
    relation: RELATIONS.includes(c.relation) ? c.relation : 'adjacent',
    similarity: Math.max(1, Math.min(5, Number(c.similarity) || 3)),
    why: c.why ?? '',
    operatesInTargetMarket: c.operatesInTargetMarket ?? null,
    verified: false,
    verifiedBy: [],
    wiki: null,
    facts: null,
    targetApp: null,
  };
  if (!out.name) return out;
  const page = await findCompanyPage(out.name, 'company');
  if (page) {
    out.wiki = { title: page.title, url: page.url, description: page.description, extract: truncate(page.extract, 600) };
    out.verified = true;
    out.verifiedBy.push('wikipedia');
    if (page.wikidataId) {
      for (let attempt = 0; attempt < 2 && !out.facts; attempt++) {
        try {
          out.facts = await wikidataFacts(page.wikidataId);
        } catch (err) {
          if (attempt) ctx.log('scout', `Wikidata facts unavailable for ${out.name}: ${err.message}`, 'warn');
        }
      }
      if (out.facts) out.verifiedBy.push('wikidata');
    }
  }
  return out;
}

async function marketScan(terms, target, ctx) {
  const countries = uniqBy([target, ...config.appStoreCountries].filter((c) => COUNTRY_NAMES[c]), (c) => c);
  const jobs = [];
  for (const term of terms.slice(0, 2)) for (const cc of countries) jobs.push({ term, cc });
  ctx.log('scout', `Scanning the App Store in ${countries.length} markets for "${terms.slice(0, 2).join('", "')}"…`);
  const res = await pool(jobs, 4, ({ term, cc }) => searchApps(term, cc, 6));
  const byCountry = {};
  res.forEach((r, i) => {
    if (!r.ok) return;
    const cc = jobs[i].cc;
    byCountry[cc] ??= [];
    byCountry[cc].push(...r.value.map((a) => ({ ...a, term: jobs[i].term })));
  });
  // Relevance filter: App Store search is fuzzy (it returns YouTube for "meal kit" in some
  // stores). Keep an app only if its name or description mentions a meaningful search word.
  const STOP = new Set(['app', 'apps', 'the', 'for', 'and', 'with', 'online', 'my', 'your', 'best', 'free']);
  const relevant = (a) => {
    const hay = normalize(`${a.name} ${a.description}`);
    const words = normalize(a.term).split(' ').filter((w) => w.length > 2 && !STOP.has(w));
    const stems = words.map((w) => w.replace(/(ing|ers|er|es|s)$/, '')).filter((w) => w.length > 2);
    if (!stems.length) return true;
    const hits = stems.filter((s) => hay.includes(s)).length;
    return hits >= Math.max(1, Math.ceil(stems.length / 2)) && (stems.length < 3 || hits >= 2);
  };
  const markets = countries.map((cc) => {
    const apps = uniqBy((byCountry[cc] ?? []).filter(relevant), (a) => a.appId).sort((a, b) => b.ratings - a.ratings).slice(0, 5);
    const total = apps.reduce((s, a) => s + a.ratings, 0);
    return { country: cc, countryName: COUNTRY_NAMES[cc], apps, totalRatings: total, topRatings: apps[0]?.ratings ?? 0 };
  });
  return markets;
}

function structuredEvents(p) {
  const ev = [];
  const f = p.facts;
  const src = f ? { type: 'wikidata', url: f.url } : null;
  if (f?.inception?.[0]) ev.push({ date: String(f.inception[0]), event: `Founded${f.founders?.length ? ' by ' + f.founders.slice(0, 3).join(', ') : ''}${f.headquarters?.[0] ? ' in ' + f.headquarters[0] : ''}`, source: src, verified: true, kind: 'founding' });
  // One "metrics" event per year: revenue + headcount together.
  const byYear = {};
  for (const [label, list] of [['revenue', f?.revenue], ['employees', f?.employees]]) {
    for (const r of asArray(list)) {
      const m = String(r).match(/\((\d{4})\)/);
      if (!m) continue;
      (byYear[m[1]] ??= {})[label] = String(r).replace(/\s*\(.*\)/, '');
    }
  }
  const years = Object.keys(byYear).sort();
  const keep = years.length <= 4 ? years : [years[0], years[Math.floor(years.length / 3)], years[Math.floor((2 * years.length) / 3)], years.at(-1)];
  for (const y of new Set(keep)) {
    const x = byYear[y];
    const parts = [x.revenue && `revenue ${x.revenue}`, x.employees && `${x.employees} employees`].filter(Boolean);
    ev.push({ date: y, event: parts.join(' · ').replace(/^./, (c) => c.toUpperCase()), source: src, verified: true, kind: 'metric' });
  }
  if (f?.dissolved?.[0]) ev.push({ date: String(f.dissolved[0]), event: 'Dissolved / shut down', source: src, verified: true, kind: 'outcome' });
  if (f?.stockExchange?.length) ev.push({ date: null, event: `Listed on ${f.stockExchange.join(', ')}`, source: src, verified: true, kind: 'outcome' });
  if (f?.ownedBy?.length || f?.parent?.length) ev.push({ date: null, event: `Owned by / part of ${[...asArray(f.ownedBy), ...asArray(f.parent)].slice(0, 2).join(', ')}`, source: src, verified: true, kind: 'outcome' });
  if (p.firstApp) ev.push({ date: p.firstApp.firstRelease, event: `First iOS app release ("${p.firstApp.name}", ${COUNTRY_NAMES[p.firstApp.country] ?? p.firstApp.country}); ${p.firstApp.ratings.toLocaleString('en-US')} ratings today`, source: { type: 'appstore', url: p.firstApp.url }, verified: true, kind: 'product' });
  const named = new RegExp(`\\b${p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  for (const h of asArray(p.hn).filter((h) => /^(show|launch) hn/i.test(h.title ?? '') && named.test(h.title))) {
    ev.push({ date: h.date, event: `${h.title} (${h.points ?? 0} points)`, source: { type: 'hackernews', url: h.url }, verified: true, kind: 'launch' });
  }
  return ev;
}

async function journeyAgent(p, idea, ctx) {
  const text = p.wiki ? await pageText(p.wiki.title) : '';
  if (!text) return { narrative: [], dropped: 0, outcome: 'unknown' };
  const out = await chat({
    agent: 'scout.journey',
    usage: ctx.usage,
    log: (m) => ctx.log('scout', m, 'warn'),
    maxTokens: 2200,
    system: `You extract a company's journey from a Wikipedia article for a founder who is considering a similar business.
Rules: use ONLY facts in the article. Every event MUST include "quote": a sentence copied VERBATIM from the article that proves it.
Never invent funding amounts or dates. If the article does not say it, leave it out.`,
    user: `Founder's idea (for relevance): ${idea.pitch}

Company: ${p.name}
ARTICLE:
"""
${text}
"""

Return JSON:
{
  "events": [ { "date": "YYYY or YYYY-MM", "event": "what happened, max 18 words", "kind": "founding|funding|launch|expansion|pivot|acquisition|crisis|ipo|shutdown|other", "quote": "verbatim sentence from the article" } ],
  "outcome": "growing|stable|acquired|public|struggling|dead|unknown",
  "outcomeQuote": "verbatim sentence supporting the outcome, or empty",
  "whatItTook": "one sentence: capital, time, or capability the article shows was needed (only if stated)",
  "lessons": ["2-3 lessons relevant to the founder's idea, each grounded in an event above"]
}
6 to 12 events, chronological.`,
    validate: requireKeys({ events: 'array' }),
  });
  let dropped = 0;
  const narrative = [];
  for (const e of asArray(out.events)) {
    const v = verifyQuote(e.quote ?? '', text);
    if (!v.ok) {
      dropped++;
      continue;
    }
    narrative.push({
      date: e.date ? String(e.date) : null,
      event: e.event,
      kind: e.kind ?? 'other',
      quote: e.quote,
      source: { type: 'wikipedia', url: p.wiki.url },
      verified: true,
      match: v.method,
    });
  }
  const outcomeOk = out.outcomeQuote ? verifyQuote(out.outcomeQuote, text).ok : false;
  return {
    narrative,
    dropped,
    outcome: outcomeOk ? out.outcome : 'unknown',
    outcomeQuote: outcomeOk ? out.outcomeQuote : null,
    whatItTook: out.whatItTook ?? '',
    lessons: asArray(out.lessons).slice(0, 3),
  };
}

const sortKey = (d) => (d ? String(d).padEnd(10, '0') : '9999');

/**
 * Is a company really operating in the target market, or is its app just listed there?
 * Global apps are often downloadable everywhere (expats, travellers): HelloFresh has 54
 * ratings in India vs 219k in the US, and does not deliver in India. Local traction means
 * a meaningful absolute number AND a meaningful share of its home-market footprint.
 */
export function classifyPresence(targetApp, homeApp) {
  if (!targetApp) return { status: 'none' };
  const t = targetApp.ratings ?? 0;
  const h = homeApp?.ratings ?? 0;
  const enough = t >= 300;
  const share = h > 0 ? t / h : 1;
  if (enough && share >= 0.03) return { status: 'local_traction', ratings: t, homeRatings: h || null };
  return { status: 'listed_only', ratings: t, homeRatings: h || null };
}

/** HQ in the target market, preferring Wikidata's country over the model's guess. */
function hqInTarget(p, target) {
  const name = COUNTRY_NAMES[target];
  if (p.facts?.country?.length) return p.facts.country.some((c) => normalize(c) === normalize(name));
  return p.country === target;
}

function saturationSignals(precedents, markets, target) {
  // Only code-verified presence counts: HQ in the market, or real local app traction.
  // The model's own "operates in your market" belief is NOT evidence.
  const inTarget = precedents.filter(
    (p) => p.verified && (p.relation === 'direct_competitor' || p.similarity >= 4) &&
      (hqInTarget(p, target) || p.targetPresence?.status === 'local_traction'),
  );
  const targetMarket = markets.find((m) => m.country === target);
  const bigApps = (targetMarket?.apps ?? []).filter((a) => a.ratings >= 1000);
  const elsewhere = precedents.filter((p) => p.verified && p.country && p.country !== target && p.similarity >= 4);
  let score = inTarget.length * 25 + bigApps.length * 12 + Math.min(20, elsewhere.length * 5);
  score = Math.max(0, Math.min(100, score));
  return {
    score,
    directInTarget: inTarget.map((p) => p.name),
    bigAppsInTarget: bigApps.map((a) => `${a.name} (${a.ratings.toLocaleString('en-US')} ratings)`),
    provenElsewhere: elsewhere.map((p) => `${p.name} (${COUNTRY_NAMES[p.country] ?? p.country})`),
  };
}

export async function verdictAgent(idea, concept, precedents, markets, signals, ctx) {
  const target = idea.region;
  const tName = COUNTRY_NAMES[target] ?? target;
  const lines = precedents.map((p) => {
    const t = p.journey?.outcome && p.journey.outcome !== 'unknown' ? `, outcome: ${p.journey.outcome}` : '';
    const f = p.facts?.inception?.[0] ? `, founded ${p.facts.inception[0]}` : '';
    let presence;
    if (!p.verified) presence = `presence in ${tName}: UNVERIFIED (company itself not confirmed)`;
    else if (hqInTarget(p, target)) presence = `presence in ${tName}: HQ there (verified)`;
    else if (p.targetPresence?.status === 'local_traction') presence = `presence in ${tName}: real local traction (${p.targetPresence.ratings} local app ratings, verified)`;
    else if (p.targetPresence?.status === 'listed_only') presence = `presence in ${tName}: NOT operating. App is only listed in the store (${p.targetPresence.ratings} local ratings${p.targetPresence.homeRatings ? ` vs ${p.targetPresence.homeRatings} at home` : ''}), typical of expats or travellers`;
    else presence = `presence in ${tName}: no evidence`;
    return `- ${p.name} [HQ ${COUNTRY_NAMES[p.country] ?? p.country}] ${p.relation}, similarity ${p.similarity}/5, ${p.verified ? 'VERIFIED company' : 'UNVERIFIED company (model memory)'}${f}${t}; ${presence}. ${p.why}`;
  });
  const mk = markets.map((m) => `${m.countryName}: ${m.apps.slice(0, 3).map((a) => `${a.name} (${a.ratings})`).join(', ') || 'nothing relevant'}`);
  return chat({
    agent: 'scout.verdict',
    usage: ctx.usage,
    log: (m) => ctx.log('scout', m, 'warn'),
    temperature: 0.2,
    maxTokens: 2400,
    system: `You are a candid, neutral startup advisor who knows local market realities (labour costs, habits, incomes, infrastructure).
Tone: factual and respectful, never condescending. Describe barriers as conditions that hold today and could change, not as reasons the idea is bad. You protect founders from wasting years on an idea that already exists, and you also spot ideas that are proven in other countries but missing in theirs.
You never tell the founder whether to proceed. You describe the landscape and ask hard questions.
Factual discipline (critical):
- Say a company operates in the target market ONLY if its line says "HQ there (verified)" or "real local traction". Never infer presence from your own memory.
- For UNVERIFIED companies, write "reportedly" and never present them as confirmed facts in the headline.
- An app that is only listed in a store is NOT a local operation.`,
    user: `${ideaBlock(idea)}
Concept: ${concept}

PRECEDENTS FOUND:
${lines.join('\n')}

APP STORE (top apps by rating count, per market):
${mk.join('\n')}

RULE-BASED SATURATION SIGNALS (computed by code): score ${signals.score}/100; verified direct players in target market: ${signals.directInTarget.join(', ') || 'none'}; big apps in target market: ${signals.bigAppsInTarget.join(', ') || 'none'}.

The founder's most important question is not "does it exist?" but "why isn't it big in ${tName} yet, and is that reason still true?". Answer it in localGap with 2-3 reasons (max 3). Think like a local: cheaper substitutes (e.g. hiring a cook can cost less than a meal-kit subscription), habits, incomes, infrastructure, regulation, payment norms. If the reason is structural, say so plainly.

Classify as exactly one verdict:
- "already_solved": the same product for the same customer already exists and is established in the target market. The idea, as stated, needs a clear edge.
- "crowded_with_gaps": real players exist in the target market but there are visible gaps (segment, price, geography, model).
- "proven_elsewhere": the model works in other countries but is absent or weak in the target market.
- "novel_unproven": no close precedent anywhere. Warn that this can also mean there is no market.

Return JSON:
{
  "verdict": "${VERDICTS.join(' | ')}",
  "headline": "one clear, neutral sentence, max 18 words, naming the key companies",
  "explanation": "max 2 short sentences",
  "localGap": {
    "answer": "ONE clear, neutral sentence, max 22 words: the single biggest reason this model has not (yet) taken off in ${tName}. If it is already solved there, say what it took the winners to win there.",
    "reasons": [ { "label": "a specific claim in max 5 words, e.g. 'A cook costs less', NOT the category name", "detail": "max 20 words, concrete. Use plain comparisons (e.g. 'a part-time cook costs about the same per month as the subscription'), NOT specific prices, percentages or statistics: you cannot verify them", "kind": "cheaper_substitute | habit | economics | infrastructure | regulation | competition | timing" } ],
    "substitute": "what the customer in ${tName} uses or does instead today, in plain words, no prices (max 16 words)",
    "wouldWorkIf": "the condition under which it could work in ${tName}, max 18 words"
  },
  "nearest": "name of the single nearest precedent from the list",
  "incumbentsInYourMarket": ["names of companies with VERIFIED presence in the target market only"],
  "reportedInYourMarket": ["unverified companies you believe operate there (will be shown as 'reportedly')"],
  "provenElsewhere": [ { "name": "", "country": "ISO-2", "whyItWorked": "", "transferRisk": "what has held this model back in the target market so far, phrased neutrally as a condition that could change (max 16 words)" } ],
  "openAngles": ["specific gaps a newcomer could attack, if any"],
  "hardQuestions": ["3 questions the founder must answer before going further"]
}`,
    validate: (o) => {
      const e = requireKeys({ verdict: 'string', headline: 'string', hardQuestions: 'array' })(o);
      if (e) return e;
      if (!VERDICTS.includes(o.verdict)) return `verdict must be one of ${VERDICTS.join(', ')}`;
      const bad = presenceClaimViolations(`${o.headline}. ${o.explanation ?? ''} ${o.localGap?.answer ?? ''}`, precedents, target);
      if (bad.length) {
        return `You stated that ${bad.join(', ')} operate(s) in ${tName}, but code verified NO presence there (an app listed in the store is not presence). Rewrite headline and explanation without that claim, or say "reportedly" for unverified companies.`;
      }
      return null;
    },
  });
}

/**
 * Deterministic fact check on the verdict text: a sentence that names a company AND the
 * target country (without negation) is a presence claim; it must be backed by code-verified
 * presence (HQ or real local traction). Unverified companies are allowed with "reportedly".
 */
export function presenceClaimViolations(text, precedents, target) {
  const countryName = COUNTRY_NAMES[target] ?? target;
  const allowed = new Set(
    precedents.filter((p) => p.verified && (hqInTarget(p, target) || p.targetPresence?.status === 'local_traction')).map((p) => normalize(p.name)),
  );
  const sentences = String(text).split(/(?<=[.!?;])\s+/);
  const out = new Set();
  for (const s of sentences) {
    const ns = normalize(s);
    if (!ns.includes(normalize(countryName))) continue;
    if (/\b(not|no|never|absent|without|isn t|doesn t|hasn t|lacks?|yet to|outside)\b/.test(ns)) continue;
    for (const p of precedents) {
      const n = normalize(p.name);
      if (!n || !ns.includes(n) || allowed.has(n)) continue;
      if (/\breportedly\b/.test(ns) && !p.verified) continue;
      out.add(p.name);
    }
  }
  return [...out];
}

export async function runPrecedentScout(project, ctx) {
  const idea = project.idea;
  const target = idea.region;
  ctx.log('scout', 'Abstracting the business model and listing candidate precedents worldwide…');
  const concept = await conceptAgent(idea, ctx);
  const raw = uniqBy(asArray(concept.candidates), (c) => normalize(c.name)).slice(0, 12);
  ctx.log('scout', `Model proposed ${raw.length} candidates. Verifying each against Wikipedia / Wikidata…`);

  const scanPromise = marketScan(asArray(concept.appStoreTerms).filter(Boolean), target, ctx);
  const verified = (await pool(raw, 3, (c) => verifyCandidate(c, ctx))).map((r, i) =>
    r.ok ? r.value : { ...raw[i], verified: false, verifiedBy: [], error: String(r.error?.message ?? r.error) },
  );
  const nVer = verified.filter((p) => p.verified).length;
  ctx.log('scout', `${nVer}/${verified.length} candidates verified on Wikipedia; the rest are labelled "unverified (model memory)".`);

  // Presence of the closest candidates in the founder's market + their first app.
  const closest = [...verified].sort((a, b) => b.similarity - a.similarity).slice(0, 6);
  ctx.log('scout', `Checking whether the ${closest.length} closest players have a live app in ${COUNTRY_NAMES[target] ?? target}…`);
  await pool(closest, 2, async (p) => {
    const credible = (a) => (a && (a.ratings >= 50 || normalize(a.seller ?? '').includes(normalize(p.name))) ? a : null);
    const inTarget = credible(await findAppByName(p.name, target).catch(() => null));
    const home = p.country && p.country !== target && COUNTRY_NAMES[p.country]
      ? credible(await findAppByName(p.name, p.country).catch(() => null))
      : null;
    p.targetPresence = classifyPresence(inTarget, home);
    if (p.targetPresence.status === 'local_traction') p.targetApp = inTarget;
    if (inTarget || home) {
      p.verifiedBy.push('appstore');
      p.verified = true;
    }
    // Journey event "first app release": only from the home market, or from the target market when it is a real local operation.
    const localApp = p.targetPresence.status === 'local_traction' || p.country === target ? inTarget : null;
    p.firstApp = [localApp, home].filter(Boolean).sort((a, b) => (a.firstRelease ?? '9').localeCompare(b.firstRelease ?? '9'))[0] ?? null;
    p.hn = await hnLaunches(p.name, 5).catch(() => []);
  });

  const markets = await scanPromise;

  // Journeys for the nearest verified precedents (prefer other-market proofs + direct rivals).
  const journeyTargets = verified
    .filter((p) => p.verified && p.wiki)
    .sort((a, b) => b.similarity - a.similarity || (a.relation === 'same_model_other_market' ? -1 : 1))
    .slice(0, 4);
  ctx.log('scout', `Reconstructing the journey of ${journeyTargets.map((p) => p.name).join(', ') || 'no verified precedent'}…`);
  let droppedTotal = 0;
  await pool(journeyTargets, 2, async (p) => {
    try {
      const j = await journeyAgent(p, idea, ctx);
      droppedTotal += j.dropped;
      p.journey = j;
    } catch (err) {
      ctx.log('scout', `Journey for ${p.name} failed: ${err.message}`, 'warn');
      p.journey = { narrative: [], dropped: 0, outcome: 'unknown' };
    }
  });
  for (const p of verified) {
    const structured = structuredEvents(p);
    const foundingYear = structured.find((e) => e.kind === 'founding')?.date?.slice(0, 4);
    // Prefer the structured founding event; drop narrative duplicates of it.
    const narrative = (p.journey?.narrative ?? []).filter((e) => !(foundingYear && e.kind === 'founding' && String(e.date ?? '').startsWith(foundingYear)));
    const events = [...structured, ...narrative];
    p.timeline = uniqBy(events, (e) => `${e.date}|${normalize(e.event).slice(0, 40)}`).sort((a, b) => sortKey(a.date).localeCompare(sortKey(b.date)));
    delete p.hn;
  }
  if (droppedTotal) ctx.log('verifier', `Dropped ${droppedTotal} timeline event(s) whose quote could not be found in the source article.`, 'warn');

  const signals = saturationSignals(verified, markets, target);
  ctx.log('scout', 'Judging saturation and writing the verdict…');
  const v = await verdictAgent(idea, concept.concept, verified, markets, signals, ctx);

  // Guardrail: the model may not call an idea "novel" when code found verified direct rivals at home.
  let verdict = v.verdict;
  let corrected = null;
  if (verdict === 'novel_unproven' && signals.directInTarget.length) {
    verdict = 'crowded_with_gaps';
    corrected = `Model said "novel_unproven" but code found verified direct players in your market (${signals.directInTarget.join(', ')}). Verdict corrected.`;
  } else if (verdict === 'proven_elsewhere' && signals.directInTarget.length >= 2) {
    verdict = 'crowded_with_gaps';
    corrected = `Model said "proven_elsewhere" but ${signals.directInTarget.length} verified direct players already operate in your market. Verdict corrected.`;
  }
  if (corrected) ctx.log('guardrail', corrected, 'warn');

  const nearestName = normalize(v.nearest ?? '');
  const nearest = verified.find((p) => normalize(p.name) === nearestName) ?? journeyTargets[0] ?? verified[0];
  // If the nearest player has no public, citable history, show the closest one that does.
  const hasJourney = (p) => (p?.timeline ?? []).filter((e) => e.date && /wiki/.test(e.source?.type ?? '')).length >= 3;
  const nearestDocumented = hasJourney(nearest)
    ? null
    : verified.filter(hasJourney).sort((a, b) => b.similarity - a.similarity || b.timeline.length - a.timeline.length)[0] ?? null;

  return {
    runAt: new Date().toISOString(),
    concept: concept.concept,
    category: concept.category ?? '',
    appStoreTerms: concept.appStoreTerms,
    verdict,
    verdictCorrected: corrected,
    headline: v.headline,
    explanation: v.explanation ?? '',
    nearest: nearest?.name ?? null,
    nearestDocumented: nearestDocumented?.name ?? null,
    // Code, not the model, decides who counts as "already in your market".
    incumbentsInYourMarket: verified.filter((p) => p.verified && (hqInTarget(p, target) || p.targetPresence?.status === 'local_traction')).map((p) => p.name),
    reportedInYourMarket: uniqBy(
      [...asArray(v.incumbentsInYourMarket), ...asArray(v.reportedInYourMarket)]
        .map((n) => String(n).replace(/\s*\((reportedly|unverified)\)\s*$/i, '').trim())
        .filter(Boolean)
        .filter((n) => !verified.some((p) => normalize(p.name) === normalize(n) && p.verified && (hqInTarget(p, target) || p.targetPresence?.status === 'local_traction')))
        .filter((n) => !verified.some((p) => normalize(p.name) === normalize(n) && p.targetPresence?.status === 'listed_only')),
      normalize,
    ),
    listedOnlyInYourMarket: verified.filter((p) => p.targetPresence?.status === 'listed_only').map((p) => ({ name: p.name, ratings: p.targetPresence.ratings, homeRatings: p.targetPresence.homeRatings })),
    localGap: cleanLocalGap(v.localGap),
    provenElsewhere: asArray(v.provenElsewhere),
    openAngles: asArray(v.openAngles),
    hardQuestions: asArray(v.hardQuestions),
    signals,
    items: verified.sort((a, b) => Number(b.verified) - Number(a.verified) || b.similarity - a.similarity),
    markets,
    droppedEvents: droppedTotal,
  };
}

export function cleanLocalGap(g) {
  if (!g || typeof g !== 'object' || !g.answer) return null;
  return {
    answer: String(g.answer),
    reasons: asArray(g.reasons).filter((r) => r && r.label).slice(0, 3).map((r) => ({ label: String(r.label), detail: String(r.detail ?? ''), kind: String(r.kind ?? '') })),
    substitute: g.substitute ? String(g.substitute) : '',
    wouldWorkIf: g.wouldWorkIf ? String(g.wouldWorkIf) : '',
  };
}

/** Differentiation stress-test: the founder states why they win; the agent pushes back. */
export async function challengeDifferentiation(project, statement, ctx) {
  const pr = project.precedents;
  const rivals = (pr?.items ?? []).filter((p) => p.similarity >= 3).slice(0, 6).map((p) => `${p.name} (${COUNTRY_NAMES[p.country] ?? p.country}, ${p.relation})`);
  return chat({
    agent: 'scout.challenge',
    usage: ctx.usage,
    log: (m) => ctx.log('scout', m, 'warn'),
    temperature: 0.3,
    maxTokens: 1200,
    system: `You are a skeptical seed investor. A founder explains why they will win against existing players.
Classify the differentiation and challenge it. Be concrete, cite the named rivals, never be rude, never decide for the founder.`,
    user: `${ideaBlock(project.idea)}
Landscape verdict: ${pr?.verdict} - ${pr?.headline}
Closest rivals: ${rivals.join('; ')}

FOUNDER'S DIFFERENTIATION:
"""${statement}"""

Return JSON:
{
  "type": "feature | segment | geography | distribution | business_model | cost_structure | network_effect | regulatory | none",
  "copyability": "easy | moderate | hard",
  "whyCopyable": "one sentence: how fast could the strongest rival copy this, and why",
  "challenges": ["3 sharp questions or counter-arguments, naming rivals"],
  "whatWouldMakeItStronger": "one sentence",
  "testableClaim": "the differentiation rewritten as one falsifiable assumption"
}`,
    validate: requireKeys({ type: 'string', challenges: 'array', testableClaim: 'string' }),
  });
}
