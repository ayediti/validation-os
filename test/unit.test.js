import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyQuote, extractJSON, normalize, stripHtml } from '../src/util.js';
import { computeConfidence, decisionMismatches } from '../src/confidence.js';

test('verifyQuote: exact match survives punctuation / case / smart quotes', () => {
  const src = 'I cancelled HelloFresh after 3 weeks – the boxes were “way too expensive” for two people.';
  assert.equal(verifyQuote('I cancelled HelloFresh after 3 weeks, the boxes were "way too expensive"', src).ok, true);
});

test('verifyQuote: invented quote is rejected', () => {
  const src = 'We tried meal kits for a month and liked the recipes.';
  const r = verifyQuote('Meal kits saved us hundreds of euros every single month', src);
  assert.equal(r.ok, false);
});

test('verifyQuote: tolerates one dropped filler word via trigrams', () => {
  const src = 'Honestly I spend about two hours every Sunday planning the meals for the whole week and shopping for them.';
  const r = verifyQuote('I spend about two hours every Sunday planning the meals for the whole week and shopping for them', src);
  assert.equal(r.ok, true);
});

test('verifyQuote: very short quotes are not accepted as evidence', () => {
  assert.equal(verifyQuote('yes', 'yes').ok, false);
});

test('extractJSON: handles fences, prose and trailing commas', () => {
  assert.deepEqual(extractJSON('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJSON('Sure! Here it is: {"a":[1,2,],"b":"x}"} hope that helps'), { a: [1, 2], b: 'x}' });
});

test('normalize + stripHtml', () => {
  assert.equal(normalize('  Héllo, WORLD!! '), 'hello world');
  assert.equal(stripHtml('<p>a &amp; b</p><p>c&#x27;d</p>'), 'a & b\nc\'d');
});

test('presence: a global app listed in a market is not a local operation', async () => {
  const { classifyPresence } = await import('../src/agents/precedents.js');
  // HelloFresh: 54 ratings in India vs 219k in the US -> just listed
  assert.equal(classifyPresence({ ratings: 54 }, { ratings: 219416 }).status, 'listed_only');
  assert.equal(classifyPresence({ ratings: 900 }, { ratings: 219416 }).status, 'listed_only');
  // HelloFresh in France: 38k vs 219k -> real local traction
  assert.equal(classifyPresence({ ratings: 38246 }, { ratings: 219416 }).status, 'local_traction');
  // local-only app with no home store comparison
  assert.equal(classifyPresence({ ratings: 1200 }, null).status, 'local_traction');
  assert.equal(classifyPresence(null, { ratings: 5 }).status, 'none');
});

test('presence: verdict text claiming an unverified presence is caught', async () => {
  const { presenceClaimViolations } = await import('../src/agents/precedents.js');
  const precedents = [
    { name: 'HelloFresh', verified: true, country: 'de', facts: { country: ['Germany'] }, targetPresence: { status: 'listed_only', ratings: 54 } },
    { name: 'FreshMenu', verified: false, country: 'in' },
    { name: 'Swiggy', verified: true, country: 'in', facts: { country: ['India'] } },
  ];
  assert.deepEqual(presenceClaimViolations('HelloFresh is already in India, so you are late.', precedents, 'in'), ['HelloFresh']);
  assert.deepEqual(presenceClaimViolations('FreshMenu already serves India.', precedents, 'in'), ['FreshMenu']);
  assert.deepEqual(presenceClaimViolations('FreshMenu reportedly serves India.', precedents, 'in'), []);
  assert.deepEqual(presenceClaimViolations('Swiggy dominates India.', precedents, 'in'), []);
  assert.deepEqual(presenceClaimViolations('HelloFresh is not present in India.', precedents, 'in'), []);
});

const A = { id: 'a1', statement: 'x', prior: 50, killThreshold: 30, killCriterion: 'fewer than 3 of 10 pay', selected: true };
const ev = (id, stance, strength, verdict, sourceType = 'hackernews') => ({ id, assumptionId: 'a1', stance, strength, verified: true, founderVerdict: verdict, sourceType });

test('confidence: only accepted evidence counts', () => {
  const c = computeConfidence(A, [ev('1', 'supports', 'strong', null)]);
  assert.equal(c.value, 50);
  const c2 = computeConfidence(A, [ev('1', 'supports', 'strong', null)], { includePending: true });
  assert.ok(c2.value > 50);
});

test('confidence: one strong contradiction outweighs one strong support', () => {
  const c = computeConfidence(A, [ev('1', 'supports', 'strong', 'accepted'), ev('2', 'contradicts', 'strong', 'accepted')]);
  assert.ok(c.value < 50, `expected < 50, got ${c.value}`);
});

test('confidence: weak opinions barely move the needle; repeats have diminishing returns', () => {
  const five = Array.from({ length: 5 }, (_, i) => ev(String(i), 'supports', 'weak', 'accepted'));
  const c = computeConfidence(A, five);
  assert.ok(c.value < 72, `5 weak opinions should not make you confident, got ${c.value}`);
});

test('mismatch: GO below own kill line is flagged high', () => {
  const p = { assumptions: [A], evidence: [ev('1', 'contradicts', 'strong', 'accepted'), ev('2', 'contradicts', 'strong', 'accepted')], precedents: null };
  const m = decisionMismatches(p, 'go');
  assert.ok(m.some((x) => x.severity === 'high' && /below the line you set yourself/.test(x.text)));
});

test('mismatch: unreviewed evidence and one-sided acceptance are flagged', () => {
  const evs = [ev('1', 'supports', 'weak', 'accepted'), ev('2', 'supports', 'weak', 'accepted'), ev('3', 'supports', 'weak', 'accepted'), ev('4', 'contradicts', 'strong', null)];
  const m = decisionMismatches({ assumptions: [A], evidence: evs }, 'go');
  assert.ok(m.some((x) => /never reviewed/.test(x.text)));
  assert.ok(m.some((x) => /only supporting evidence/.test(x.text)));
  assert.ok(m.some((x) => /single source type/.test(x.text)));
});
