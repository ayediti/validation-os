// A deterministic OpenAI-compatible mock used by the e2e test, so the whole
// pipeline (real public data sources + verifiers + guardrails) can be tested
// without any API key. It deliberately fabricates one quote per call to prove
// that the code-side verifier discards hallucinations.
import http from 'node:http';

const sentences = (t) => String(t).split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.split(' ').length >= 6 && s.length < 260);

function respond(system, user) {
  if (/venture analyst/.test(system)) {
    return {
      concept: 'Weekly subscription delivering pre-portioned ingredients with recipes',
      category: 'Meal kits',
      appStoreTerms: ['meal kit', 'recipe box'],
      candidates: [
        { name: 'HelloFresh', country: 'de', relation: 'direct_competitor', similarity: 5, operatesInTargetMarket: true, why: 'Global meal-kit leader, operates in France.' },
        { name: 'Blue Apron', country: 'us', relation: 'same_model_other_market', similarity: 5, operatesInTargetMarket: false, why: 'US meal-kit pioneer.' },
        { name: 'Gousto', country: 'gb', relation: 'same_model_other_market', similarity: 5, operatesInTargetMarket: false, why: 'UK recipe box.' },
        { name: 'Marley Spoon', country: 'de', relation: 'direct_competitor', similarity: 4, operatesInTargetMarket: null, why: 'Meal kits in EU, US, AU.' },
        { name: 'Zzyzx Mealz Totally Fake', country: 'fr', relation: 'adjacent', similarity: 2, operatesInTargetMarket: null, why: 'Fabricated to test verification.' },
      ],
    };
  }
  if (/extract a company's journey/.test(system)) {
    const art = user.split('"""')[1] ?? '';
    const ss = sentences(art).filter((s) => /\b(19|20)\d{2}\b/.test(s)).slice(0, 6);
    return {
      events: [
        ...ss.map((s) => ({ date: s.match(/\b(19|20)\d{2}\b/)[0], event: s.slice(0, 80), kind: 'other', quote: s })),
        { date: '2099', event: 'Invented event', kind: 'other', quote: 'The company was acquired by Martians for one trillion euros in a secret deal.' },
      ],
      outcome: 'public',
      outcomeQuote: ss[0] ?? '',
      whatItTook: 'Years of venture funding.',
      lessons: ['Customer retention is the core challenge.', 'Logistics costs dominate unit economics.'],
    };
  }
  if (/candid, neutral startup advisor/.test(system)) {
    return {
      verdict: 'novel_unproven', // deliberately wrong: the guardrail must correct it
      headline: 'HelloFresh and Gousto already run this model at scale.',
      explanation: 'Mock explanation.',
      nearest: 'HelloFresh',
      incumbentsInYourMarket: ['HelloFresh'],
      provenElsewhere: [{ name: 'Gousto', country: 'gb', whyItWorked: 'Tech-driven ops', transferRisk: 'French food culture' }],
      localGap: { answer: 'Busy professionals already order cheap delivery instead.', reasons: [{ label: 'Delivery is easy', detail: 'Food delivery apps cover the same need.', kind: 'cheaper_substitute' }], substitute: 'Food delivery apps', wouldWorkIf: 'Kits become as fast as delivery' },
      openAngles: ['Regional produce'],
      hardQuestions: ['Why would a HelloFresh customer switch?', 'What is your CAC?', 'What is your retention at week 8?'],
    };
  }
  if (/skeptical seed investor/.test(system)) {
    return { type: 'segment', copyability: 'moderate', whyCopyable: 'HelloFresh could launch a line.', challenges: ['a', 'b', 'c'], whatWouldMakeItStronger: 'Exclusive supply.', testableClaim: 'Busy parents will pay 10% more for local produce kits.' };
  }
  if (/assumptions that must be true/.test(system)) {
    return {
      assumptions: [
        { statement: 'Busy professionals in France cook at home at least 3 nights a week', category: 'desirability', impact: 5, uncertainty: 4, whyRisky: 'x', suggestedKillCriterion: 'Fewer than 3 of 10 interviewees cook 3+ nights', evidenceNeeded: 'x' },
        { statement: 'Customers stay subscribed for more than 3 months', category: 'viability', impact: 5, uncertainty: 5, whyRisky: 'HelloFresh churn', suggestedKillCriterion: 'Pilot retention below 30% at week 12', evidenceNeeded: 'x', fromPrecedent: 'HelloFresh' },
        { statement: 'We can deliver for under 4 euros per box', category: 'feasibility', impact: 4, uncertainty: 3, whyRisky: 'x', suggestedKillCriterion: 'Quotes above 6 euros', evidenceNeeded: 'x' },
        { statement: 'Customers find meal planning a painful weekly chore', category: 'desirability', impact: 4, uncertainty: 3, whyRisky: 'x', suggestedKillCriterion: 'x', evidenceNeeded: 'x' },
      ],
    };
  }
  if (/plan evidence searches/.test(system)) {
    const ids = [...user.matchAll(/\[(a_[a-f0-9]+)\]/g)].map((m) => m[1]);
    return { plans: ids.map((id) => ({ assumptionId: id, hnConfirm: ['meal kit subscription'], hnDisconfirm: ['cancelled meal kit'], seSites: ['cooking'], seQueries: ['meal planning'] })) };
  }
  if (/evidence analyst/.test(system)) {
    const docs = [...user.matchAll(/<doc id="([^"]+)"[^>]*>\n([\s\S]*?)\n<\/doc>/g)];
    const items = docs.slice(0, 4).map(([, id, text], i) => {
      const s = sentences(text)[0];
      return s ? { docId: id, quote: s, stance: i % 2 ? 'contradicts' : 'supports', signal: i % 3 === 0 ? 'past_behavior' : 'opinion', rationale: 'mock' } : null;
    }).filter(Boolean);
    if (docs[0]) items.push({ docId: docs[0][1], quote: 'This sentence was invented by the model and appears nowhere in the document at all.', stance: 'supports', signal: 'money_spent', rationale: 'fabricated' });
    return { items };
  }
  if (/designated skeptic/.test(system)) {
    return { counterCase: 'Mock counter case.', sourceBias: 'HN skews to developers.', missingEvidence: 'Retention data.', interviewQuestion: 'When did you last cook dinner at home?' };
  }
  if (/validation memo/.test(system)) {
    return { summary: 'Mock summary.', strongestEvidence: ['x'], biggestUnknowns: ['y'], nextExperiments: [{ assumption: 'a', experiment: 'e', successSignal: 's' }], interviewScript: { whoToTalkTo: 'w', opening: 'o', questions: ['q1', 'q2'], redFlagsToListenFor: ['r'] } };
  }
  return { error: 'unknown agent' };
}

export function startMock(port = 0) {
  return new Promise((resolve) => {
    const calls = [];
    const srv = http.createServer(async (req, res) => {
      let body = '';
      for await (const c of req) body += c;
      const j = JSON.parse(body || '{}');
      const system = j.messages?.find((m) => m.role === 'system')?.content ?? '';
      const user = j.messages?.filter((m) => m.role === 'user').pop()?.content ?? '';
      const out = respond(system, user);
      calls.push(system.slice(0, 40));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(out) } }], usage: { prompt_tokens: Math.ceil((system.length + user.length) / 4), completion_tokens: 200 } }));
    });
    srv.listen(port, () => resolve({ srv, port: srv.address().port, calls }));
  });
}
