// ASSUMPTION MAPPER
// Breaks the idea into falsifiable assumptions (desirability / viability / feasibility),
// informed by what the Precedent Scout learned (e.g. a precedent's churn crisis becomes
// an assumption to test). The founder then edits, ranks and sets kill criteria.
import { chat, requireKeys } from '../llm.js';
import { COUNTRY_NAMES } from '../sources/appstore.js';
import { uid, asArray } from '../util.js';

const CATS = ['desirability', 'viability', 'feasibility', 'differentiation'];

export async function mapAssumptions(project, ctx) {
  const { idea, precedents: pr, differentiation: diff } = project;
  const lessons = (pr?.items ?? [])
    .flatMap((p) => asArray(p.journey?.lessons).map((l) => `${p.name}: ${l}`))
    .slice(0, 8);
  const out = await chat({
    agent: 'mapper',
    usage: ctx.usage,
    log: (m) => ctx.log('mapper', m, 'warn'),
    temperature: 0.3,
    maxTokens: 2600,
    system: `You turn a startup idea into the assumptions that must be true for it to work.
Each assumption must be FALSIFIABLE (something evidence could prove wrong), specific to the target customer and market,
and phrased as a claim, not a question. Prioritise "leap of faith" assumptions: high impact and high uncertainty.
Phrase most assumptions about the world TODAY (what customers currently do, pay for, struggle with, how they use existing alternatives),
so they can be tested now with public evidence and interviews. Avoid future KPIs of the product (e.g. "12% conversion after launch"): at most 2 such viability assumptions.`,
    user: `Pitch: ${idea.pitch}
Customer: ${idea.customer || 'not specified'}
Problem: ${idea.problem || 'not specified'}
Business model: ${idea.businessModel || 'not specified'}
Market: ${idea.regionName || COUNTRY_NAMES[idea.region] || idea.region}

Precedent verdict: ${pr?.verdict ?? 'n/a'} - ${pr?.headline ?? ''}
${pr?.localGap ? `Why it is not big in this market yet (model's reading; turn the top reason into 1-2 testable assumptions): ${pr.localGap.answer} ${pr.localGap.reasons.map((r) => r.label + ': ' + r.detail).join('; ')}. Used instead today: ${pr.localGap.substitute}` : ''}
Lessons from precedents:
${lessons.map((l) => '- ' + l).join('\n') || '- none'}
${diff?.testableClaim ? `Founder's differentiation, as a testable claim: ${diff.testableClaim}` : ''}

Return JSON:
{
  "assumptions": [
    {
      "statement": "falsifiable claim, max 22 words",
      "category": "${CATS.join(' | ')}",
      "impact": 1-5 (5 = the business dies if false),
      "uncertainty": 1-5 (5 = we have no idea),
      "whyRisky": "one sentence, cite a precedent if relevant",
      "suggestedKillCriterion": "the observable result that would prove this false",
      "evidenceNeeded": "what kind of evidence would convince a skeptic",
      "fromPrecedent": "precedent name if this assumption comes from a precedent lesson, else empty"
    }
  ]
}
8 to 10 assumptions. ${diff?.testableClaim ? 'Include the differentiation claim as one assumption (category "differentiation").' : ''}`,
    validate: (o) => {
      const e = requireKeys({ assumptions: 'array' })(o);
      if (e) return e;
      if (o.assumptions.length < 4) return 'Give at least 4 assumptions';
      if (o.assumptions.some((a) => typeof a.statement !== 'string' || !a.statement)) return 'Every assumption needs a statement';
      return null;
    },
  });
  const list = asArray(out.assumptions).map((a) => {
    const impact = clamp15(a.impact);
    const uncertainty = clamp15(a.uncertainty);
    return {
      id: uid('a_'),
      statement: a.statement.trim(),
      category: CATS.includes(a.category) ? a.category : 'desirability',
      impact,
      uncertainty,
      risk: impact * uncertainty,
      whyRisky: a.whyRisky ?? '',
      killCriterion: '',
      suggestedKillCriterion: a.suggestedKillCriterion ?? '',
      evidenceNeeded: a.evidenceNeeded ?? '',
      fromPrecedent: a.fromPrecedent ?? '',
      prior: 50,
      killThreshold: 30,
      selected: false,
      origin: 'agent',
      edited: false,
    };
  });
  list.sort((a, b) => b.risk - a.risk);
  list.slice(0, 4).forEach((a) => (a.selected = true));
  return list;
}

const clamp15 = (x) => Math.max(1, Math.min(5, Math.round(Number(x) || 3)));
