// Deterministic, explainable confidence per assumption. No LLM involved: the
// founder can read exactly why a number moved.
//
// - Starts from the founder's own prior (default 50%).
// - Only evidence the founder ACCEPTED counts.
// - Works in log-odds; each item adds a fixed weight by stance x strength.
// - Disconfirming evidence weighs more than confirming evidence (counter
//   confirmation bias: one real "no, I tried and stopped paying" beats three "sounds cool").
// - Diminishing returns: the k-th item of the same stance counts 0.8^k
//   (ten forum posts saying the same thing are not ten independent proofs).
// - Source diversity bonus/penalty is reported, not hidden.

export const WEIGHTS = {
  supports: { strong: 0.9, weak: 0.2 },
  contradicts: { strong: -1.2, weak: -0.35 },
  neutral: { strong: 0, weak: 0 },
};

// Indirect evidence (same customer/behaviour/alternatives, not the exact claim) counts 60%.
export const PROXY_FACTOR = 0.6;

const logit = (p) => Math.log(p / (1 - p));
const sigmoid = (x) => 1 / (1 + Math.exp(-x));

export function computeConfidence(assumption, evidence, { includePending = false } = {}) {
  const prior = Math.min(0.95, Math.max(0.05, (assumption.prior ?? 50) / 100));
  const items = evidence.filter(
    (e) => e.assumptionId === assumption.id && e.verified && (e.founderVerdict === 'accepted' || (includePending && !e.founderVerdict)),
  );
  const byStance = { supports: [], contradicts: [], neutral: [] };
  for (const e of items) (byStance[e.stance] ?? byStance.neutral).push(e);
  let x = logit(prior);
  const contributions = [];
  for (const stance of ['supports', 'contradicts']) {
    // strongest first so diminishing returns hit the weak repeats
    const sorted = byStance[stance].sort((a, b) => (a.strength === 'strong' ? -1 : 1) - (b.strength === 'strong' ? -1 : 1));
    sorted.forEach((e, k) => {
      const w = (WEIGHTS[stance]?.[e.strength] ?? 0) * 0.8 ** k * (e.relevance === 'proxy' ? PROXY_FACTOR : 1);
      x += w;
      contributions.push({ evidenceId: e.id, delta: Math.round(w * 100) / 100 });
    });
  }
  const value = Math.round(sigmoid(x) * 100);
  const sourceTypes = new Set(items.map((e) => e.sourceType));
  return {
    value,
    prior: Math.round(prior * 100),
    accepted: items.length,
    supports: byStance.supports.length,
    contradicts: byStance.contradicts.length,
    strong: items.filter((e) => e.strength === 'strong').length,
    sourceDiversity: sourceTypes.size,
    contributions,
  };
}

/**
 * Consistency check between the founder's decision and their own rules.
 * Pure function; the LLM only phrases things later, it never decides.
 */
export function decisionMismatches(project, choice) {
  const out = [];
  const ev = project.evidence ?? [];
  const pending = ev.filter((e) => e.verified && !e.founderVerdict).length;
  if (pending) out.push({ severity: 'warn', text: `${pending} evidence item(s) were never reviewed. Your decision ignores them.` });

  for (const a of project.assumptions.filter((a) => a.selected)) {
    const c = computeConfidence(a, ev);
    const killAt = a.killThreshold ?? 30;
    if (choice === 'go' && c.value < killAt) {
      out.push({ severity: 'high', assumptionId: a.id, text: `You chose GO, but "${a.statement}" is at ${c.value}%, below the kill line you set yourself (${killAt}%). Your kill criterion was: "${a.killCriterion || 'not written'}".` });
    }
    if (choice === 'kill' && c.value >= Math.max(killAt + 30, 65)) {
      out.push({ severity: 'warn', assumptionId: a.id, text: `You chose KILL, but "${a.statement}" is well supported (${c.value}%). Make sure the reason for stopping is written down.` });
    }
    if (c.accepted === 0) {
      out.push({ severity: 'warn', assumptionId: a.id, text: `"${a.statement}" has no accepted evidence: its ${c.value}% is only your prior.` });
    } else if (c.strong === 0) {
      out.push({ severity: 'info', assumptionId: a.id, text: `"${a.statement}" rests only on weak signals (opinions, hypotheticals).` });
    }
    if (c.accepted >= 3 && c.sourceDiversity === 1) {
      out.push({ severity: 'info', assumptionId: a.id, text: `All evidence for "${a.statement}" comes from a single source type: echo-chamber risk.` });
    }
    if (c.accepted > 0 && c.contradicts === 0 && c.supports >= 3) {
      out.push({ severity: 'info', assumptionId: a.id, text: `You accepted only supporting evidence for "${a.statement}". Did you reject every counter-signal?` });
    }
  }
  const rejectedContra = ev.filter((e) => e.founderVerdict === 'rejected' && e.stance === 'contradicts').length;
  const rejectedSupport = ev.filter((e) => e.founderVerdict === 'rejected' && e.stance === 'supports').length;
  if (rejectedContra >= 3 && rejectedContra > 2 * Math.max(1, rejectedSupport)) {
    out.push({ severity: 'warn', text: `You rejected ${rejectedContra} contradicting items but only ${rejectedSupport} supporting ones. Possible confirmation bias.` });
  }
  const d = project.precedents;
  if (choice === 'go' && d?.verdict === 'already_solved' && !project.differentiation?.statement) {
    out.push({ severity: 'high', text: 'The Precedent Scout found this is already solved in your market, and no differentiation was written.' });
  }
  return out;
}
