// Validation OS - frontend (vanilla JS, no build step).
const $ = (sel, root = document) => root.querySelector(sel);
const main = $('#main');

const S = {
  health: null,
  projects: [],
  project: null,
  view: 'home',
  logs: [],
  es: null,
  evTab: null,
  evFilter: 'pending',
  draft: null, // local editable copy of assumptions
  saveTimer: null,
  editingDecision: false,
};

// ------------------------------------------------------------ utils
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Number(n ?? 0).toLocaleString('en-US');
const flag = (cc) => `<span class="cc">${cc && /^[a-z]{2}$/i.test(cc) ? cc.toUpperCase() : "··"}</span>`; // badge: Windows cannot draw flag emoji
const country = (cc) => S.health?.countries?.[cc] ?? (cc ? cc.toUpperCase() : 'n/a');
const pretty = (s) => String(s ?? '').replace(/_/g, ' ');
const host = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method ?? 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
  return data;
}

let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), err ? 6000 : 3000);
}
const fail = (e) => toast(e.message ?? String(e), true);

// ------------------------------------------------------------ routing
const STEPS = [
  { key: 'idea', label: 'Idea', sub: 'In plain words' },
  { key: 'precedents', label: 'Been done?', sub: 'Where, and why not here', human: 'You: defend your edge' },
  { key: 'assumptions', label: 'What must be true', sub: 'Pick the risky ones', human: 'You: set kill rules' },
  { key: 'evidence', label: 'Evidence', sub: 'Quotes, checked', human: 'You: judge each one' },
  { key: 'decision', label: 'Decision', sub: 'Your call', human: 'You decide' },
];

function stepEnabled(key) {
  const p = S.project;
  if (key === 'idea') return true;
  if (!p) return false;
  if (key === 'precedents') return true;
  if (key === 'assumptions') return Boolean(p.differentiation?.acknowledgedAt) || p.assumptions.length > 0;
  if (key === 'evidence') return Boolean(p.research) || p.job?.step === 'research';
  if (key === 'decision') return Boolean(p.research);
  return false;
}
function stepDone(key) {
  const p = S.project;
  if (!p) return false;
  return {
    idea: true,
    precedents: Boolean(p.differentiation?.acknowledgedAt),
    assumptions: Boolean(p.research),
    evidence: p.evidence.some((e) => e.founderVerdict),
    decision: Boolean(p.decision),
  }[key];
}

function go(view, id = S.project?.id) {
  location.hash = view === 'home' ? '#/' : `#/p/${id}/${view}`;
}

async function route() {
  const m = location.hash.match(/^#\/p\/(p_[a-f0-9]+)\/(\w+)/);
  if (!m) {
    closeStream();
    S.project = null;
    S.view = location.hash === '#/new' ? 'idea' : 'home';
    if (S.view === 'home') S.projects = await api('/api/projects').catch(() => []);
    return render();
  }
  if (S.draft && unsaved()) await saveAssumptions(); // never lose edits when navigating
  const [, id, view] = m;
  if (S.project?.id !== id) {
    try {
      S.project = await api(`/api/projects/${id}`);
    } catch (e) {
      fail(e);
      return go('home');
    }
    S.logs = [...(S.project.log ?? [])];
    S.draft = null;
    S.evTab = null;
    openStream(id);
    renderLog();
  }
  S.view = STEPS.some((s) => s.key === view) ? view : 'precedents';
  render();
  window.scrollTo({ top: 0 });
}
window.addEventListener('hashchange', route);

// ------------------------------------------------------------ live events
function openStream(id) {
  closeStream();
  const es = new EventSource(`/api/projects/${id}/events`);
  es.onmessage = async (msg) => {
    const ev = JSON.parse(msg.data);
    if (ev.type === 'log') {
      S.logs.push(ev);
      renderLog();
      const live = $('#liveLine');
      if (live) live.textContent = `${ev.agent}: ${ev.msg}`;
    } else if (ev.type === 'job') {
      await refresh();
      if (ev.job.status === 'error') toast(ev.job.error, true);
      else onJobDone(ev.job.step);
    }
  };
  S.es = es;
}
function closeStream() {
  S.es?.close();
  S.es = null;
}
async function refresh() {
  if (!S.project) return;
  S.project = await api(`/api/projects/${S.project.id}`);
  if (!unsaved()) { S.draft = null; S.aOrder = null; }
  render();
}
function onJobDone(step) {
  if (step === 'precedents') toast('Done. Start with the answers at the top.');
  if (step === 'assumptions') { if (S.view !== 'assumptions') go('assumptions'); toast('Tick the riskiest and say when you would drop each.'); }
  if (step === 'research') { if (S.view !== 'evidence') go('evidence'); toast('Evidence ready. Only what you accept counts.'); }
  if (step === 'decision') { S.editingDecision = false; render(); toast('Memo ready.'); }
}

async function runJob(path, body) {
  try {
    await api(path, { method: 'POST', body: body ?? {} });
    S.project.job = { step: path.split('/').pop(), status: 'running' };
    render();
    setActivity(true, true);
  } catch (e) {
    fail(e);
  }
}

// ------------------------------------------------------------ shell rendering
function renderShell() {
  const p = S.project;
  $('#topTitle').textContent = p ? p.idea.pitch : '';
  const u = p?.usage;
  const chip = $('#usageChip');
  if (u) {
    chip.hidden = false;
    chip.textContent = `${u.calls} model calls · ${fmt(u.promptTokens + u.completionTokens)} tokens${u.cachedCalls ? ` · ${u.cachedCalls} cached` : ''}`;
  } else chip.hidden = true;
  $('#activityDot').hidden = p?.job?.status !== 'running';
  document.querySelector('.layout').classList.toggle('home', !p && S.view === 'home');
  const nav = $('#steps');
  if (!p && S.view === 'home') { nav.innerHTML = ''; return; }
  nav.innerHTML = STEPS.map((s, i) => {
    const en = stepEnabled(s.key);
    const cls = ['step', S.view === s.key ? 'active' : '', stepDone(s.key) && S.view !== s.key ? 'done' : ''].join(' ');
    return `<button class="${cls}" data-step="${s.key}" ${en ? '' : 'disabled'}>
      <span class="step-num">${stepDone(s.key) && S.view !== s.key ? '✓' : i + 1}</span>
      <span><span class="step-label">${s.label}</span><span class="step-sub">${s.sub}</span>${s.human ? `<span class="step-human">◆ ${s.human}</span>` : ''}</span>
    </button>`;
  }).join('');
}

function renderLog() {
  const ol = $('#activityLog');
  ol.innerHTML = S.logs.slice(-250).map((l) => `<li class="${l.level}"><time>${new Date(l.t).toLocaleTimeString()}</time><span class="ag">${esc(l.agent)}</span>${esc(l.msg)}</li>`).join('');
  ol.scrollTop = ol.scrollHeight;
}
function setActivity(open, auto = false) {
  if (auto && window.innerWidth < 1400) return;
  $('#activity').hidden = !open;
  $('#activityBtn').setAttribute('aria-expanded', String(open));
}
$('#activityBtn').onclick = () => setActivity($('#activity').hidden);
$('#activityClose').onclick = () => setActivity(false);

function render() {
  renderShell();
  const v = S.view;
  main.innerHTML =
    v === 'home' ? viewHome()
    : v === 'idea' ? viewIdea()
    : v === 'precedents' ? viewPrecedents()
    : v === 'assumptions' ? viewAssumptions()
    : v === 'evidence' ? viewEvidence()
    : v === 'decision' ? viewDecision()
    : '';
  main.querySelectorAll('.a-stmt').forEach((t) => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; });
}

function runningPanel(step, title) {
  const p = S.project;
  if (p?.job?.status !== 'running' || p.job.step !== step) return '';
  const last = S.logs[S.logs.length - 1];
  return `<div class="running"><div class="spinner"></div><div><strong>${esc(title)}</strong>
    <div class="running-log" id="liveLine">${last ? esc(`${last.agent}: ${last.msg}`) : 'starting…'}</div></div>
    <span class="spacer"></span><button class="btn btn-ghost btn-sm" style="color:#fff;border-color:#3a4766" data-action="show-activity">Watch agents</button></div>`;
}

// ------------------------------------------------------------ HOME
function viewHome() {
  const prov = S.health?.providers ?? [];
  const steps = [
    ['Who did it, where', 'Closest companies worldwide, with dated journeys.'],
    ['The local catch', 'Why it hasn’t taken off in your market.'],
    ['Quotes, checked', 'Evidence for and against. Fake quotes removed.'],
    ['Your call', 'Kill rules set before you see evidence.'],
  ];
  return `
  <section class="hero">
    <div class="hero-copy">
      <h1>Has your idea been done? Should you build it?</h1>
      <p class="lede">Cited answers. You make every call.</p>
      <div class="row" style="margin-top:22px"><a class="btn btn-primary btn-lg" href="#/new">Check an idea →</a>
      ${prov.length ? `<span class="muted" style="font-size:13px">Free, open models</span>` : '<b style="color:var(--red);font-size:13px">No model configured</b>'}</div>
    </div>
    <div class="sample" aria-label="Example result">
      <div class="sample-tag">Example · meal kits in India</div>
      <div class="sample-ans">
        <div><span>Done elsewhere?</span><b class="yes">Yes</b><small>HelloFresh, Blue Apron</small></div>
        <div><span>Done in India?</span><b class="maybe">Unclear</b><small>none verified</small></div>
        <div><span>Crowded</span><b>20<small>/100</small></b></div>
      </div>
      <div class="sample-why">
        <span>Why not in India yet?</span>
        <p>A part-time cook costs about the same as the subscription.</p>
        <div class="sample-chips"><i>Cheaper substitute</i><i>Cooking habits</i><i>Cold-chain gaps</i></div>
      </div>
    </div>
  </section>

  <section class="home-steps">${steps.map(([t, d], i) => `<div class="hs"><i>${i + 1}</i><b>${t}</b><span>${d}</span></div>`).join('')}</section>

  <section class="card section">
    <div class="section-head"><h3>Your ideas</h3>${S.projects.length ? `<span class="muted">${S.projects.length}</span>` : ''}</div>
    ${S.projects.length ? `<ul class="project-list">${S.projects.map((p) => `
      <li><a href="#/p/${p.id}/${p.stage === 'decision' ? 'decision' : p.stage}" style="flex:1">${esc(p.pitch)}</a>
      ${p.verdict ? verdictChip(p.verdict) : ''}</li>`).join('')}</ul>` : '<p class="muted" style="margin-top:8px">None yet. <a href="#/new">Check your first idea →</a></p>'}
    ${!prov.length ? `<div class="notice" style="margin-top:12px">Add a free <code>GROQ_API_KEY</code> to <code>.env</code> and restart.</div>` : ''}
  </section>`;
}

function verdictChip(v) {
  const map = { already_solved: ['chip-bad', 'Already solved'], crowded_with_gaps: ['chip-warn', 'Crowded, with gaps'], proven_elsewhere: ['chip-ok', 'Proven elsewhere'], novel_unproven: ['chip-violet', 'Novel / unproven'] };
  const [c, l] = map[v] ?? ['', v];
  return `<span class="chip ${c}">${l}</span>`;
}

// ------------------------------------------------------------ IDEA
const EXAMPLES = [
  { pitch: 'A subscription that delivers pre-portioned ingredients and recipes so busy young professionals can cook dinner at home in 20 minutes.', customer: 'Busy urban professionals aged 25-40', problem: 'No time to plan meals and shop; ordering takeaway is expensive and unhealthy', businessModel: 'Weekly subscription, ~€8 per meal', region: 'fr' },
  { pitch: 'An app that lets small neighbourhood grocery shops take orders on WhatsApp and deliver in 30 minutes, with inventory and credit tracking.', customer: 'Independent corner shops and their regular customers', problem: 'Small shops lose customers to quick-commerce apps and track credit on paper', businessModel: 'Monthly SaaS fee per shop + small commission', region: 'ng' },
  { pitch: 'An AI tool that turns a university lecture recording into flashcards and a spaced-repetition study plan.', customer: 'University students', problem: 'Students rewatch long lectures and forget most of it before exams', businessModel: 'Freemium, €5/month premium', region: 'fr' },
];
function viewIdea() {
  const countries = S.health?.countries ?? {};
  const ex = S.ideaDraft ?? {};
  return `
  <div class="page-head"><div class="eyebrow">Step 1</div><h1>Your idea</h1></div>
  <form class="card stack" id="ideaForm">
    <label class="field"><span class="field-label">The idea in one or two sentences *</span>
      <textarea name="pitch" required minlength="15" rows="3" placeholder="e.g. A marketplace that…">${esc(ex.pitch)}</textarea></label>
    <div class="grid-2">
      <label class="field"><span class="field-label">Who is the customer?</span><input type="text" name="customer" value="${esc(ex.customer)}" placeholder="e.g. independent restaurant owners" /></label>
      <label class="field"><span class="field-label">Target market *</span>
        <select name="region" required>${Object.entries(countries).sort((a, b) => a[1].localeCompare(b[1])).map(([cc, n]) => `<option value="${cc}" ${cc === (ex.region ?? 'fr') ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
    </div>
    <label class="field"><span class="field-label">What problem do they have today?</span><input type="text" name="problem" value="${esc(ex.problem)}" /></label>
    <label class="field"><span class="field-label">How would you make money?</span><input type="text" name="businessModel" value="${esc(ex.businessModel)}" placeholder="e.g. subscription, commission, ads" /></label>
    <div class="row"><button class="btn btn-primary" type="submit">Check if it's been done →</button></div>
    <div><span class="muted" style="font-size:13px">Examples:</span><div class="examples">${EXAMPLES.map((e, i) => `<button type="button" class="btn btn-ghost btn-sm" data-action="example" data-i="${i}">${esc(e.pitch.slice(0, 48))}…</button>`).join('')}</div></div>
  </form>`;
}

// ------------------------------------------------------------ PRECEDENTS
function factsLine(it) {
  const f = it.facts ?? {};
  const out = [];
  if (f.inception?.[0]) out.push(`Founded ${esc(f.inception[0])}`);
  if (f.headquarters?.[0]) out.push(esc(f.headquarters[0]));
  const latest = (list) => list.slice().sort((a, b) => (b.match(/\((\d{4})/)?.[1] ?? '').localeCompare(a.match(/\((\d{4})/)?.[1] ?? ''))[0];
  const split = (s) => { const m = s.match(/^(.*?)\s*\((\d{4})\)$/); return m ? [m[1], m[2]] : [s, '']; };
  if (f.revenue?.length) { const [v, y] = split(latest(f.revenue)); out.push(`Revenue ${esc(v)}${y ? ` (${y})` : ''}`); }
  if (f.employees?.length) { const [v, y] = split(latest(f.employees)); out.push(`${esc(v)} staff${y ? ` (${y})` : ''}`); }
  if (f.dissolved?.[0]) out.push(`<b style="color:var(--red)">Dissolved ${esc(f.dissolved[0])}</b>`);
  if (f.stockExchange?.length) out.push(`Listed: ${esc(f.stockExchange[0])}`);
  if (it.targetPresence?.status === 'local_traction') out.push(`Live in ${esc(country(S.project.idea.region))}: ${fmt(it.targetPresence.ratings)} local app ratings`);
  else if (it.targetPresence?.status === 'listed_only') out.push(`Only listed in ${esc(country(S.project.idea.region))} store (${fmt(it.targetPresence.ratings)} ratings), not operating`);
  return out.length ? `<div class="facts">${out.map((x) => `<span>${x}</span>`).join('')}</div>` : '';
}
const outcomeChip = (o) => {
  if (!o || o === 'unknown') return '';
  const c = { growing: 'chip-ok', stable: 'chip-ok', public: 'chip-ok', acquired: 'chip-info', struggling: 'chip-warn', dead: 'chip-bad' }[o] ?? '';
  return `<span class="chip ${c}">${esc(pretty(o))}</span>`;
};
const simDots = (n) => `<span class="sim" title="Similarity ${n}/5">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</span>`;

function timelineHtml(events, limit = 14) {
  if (!events?.length) return '<p class="muted">No dated events could be verified for this company.</p>';
  return `<ol class="timeline">${events.slice(0, limit).map((e) => `
    <li class="k-${esc(e.kind ?? 'other')}"><div class="t-date">${esc(e.date ?? 'undated')}</div>
    <div class="t-event">${esc(e.event)}</div>
    <div class="t-src">${e.source?.url ? `<a href="${esc(e.source.url)}" target="_blank" rel="noopener" title="${esc(e.quote ?? '')}">${esc(e.source.type)}</a>` : esc(e.source?.type ?? '')} ${e.verified ? '· ✓ verified' : ''}</div></li>`).join('')}</ol>`;
}

// Key milestones only (founding, money, exits, failures); the rest stays one click away.
function keyTimeline(events) {
  const must = (e) => /crisis|shut|fail|ipo|exit|outcome/i.test(e.kind ?? '') || /IPO|bankrupt|withdr|shut|closed|fell/i.test(e.event);
  const nice = (e) => /fund|acqui|launch|pivot/i.test(e.kind ?? '') || /unicorn|acquir/i.test(e.event);
  const pick = new Set([events[0], ...events.filter((e) => e.date && must(e))]);
  for (const e of events.filter(nice)) { if (pick.size >= 7) break; pick.add(e); }
  const show = events.filter((e) => pick.has(e)).slice(0, 8);
  const rest = events.filter((e) => !pick.has(e));
  return timelineHtml(show, 8) + (rest.length ? `<details class="ctx"><summary>${rest.length} more events</summary><div style="white-space:normal;background:none;padding:6px 0 0">${timelineHtml(rest, 30)}</div></details>` : '');
}

function journeyCard(it, label, note = '') {
  // Only a real history counts: dated events from Wikipedia / Wikidata, not app listings or forum posts.
  const dated = (it.timeline ?? []).filter((e) => e.date && /wiki/.test(e.source?.type ?? '')).length >= 3;
  return `<section class="section card">
    <div class="eyebrow">${esc(label)}</div>
    ${note ? `<p class="muted" style="margin:-2px 0 10px;font-size:13px">${note}</p>` : ''}
    <div class="nearest">
      <div class="prec">
        <div class="prec-head"><div><div class="prec-name" style="font-size:22px;font-family:var(--serif)">${flag(it.country)} ${esc(it.name)}</div>
          <div class="prec-meta">${esc(country(it.country))} · ${esc(pretty(it.relation))} · ${simDots(it.similarity)}</div></div>
          ${outcomeChip(it.journey?.outcome)}</div>
        ${it.wiki ? `<p class="prec-meta">${esc(it.wiki.description)}. <a href="${esc(it.wiki.url)}" target="_blank" rel="noopener">Wikipedia ↗</a></p>` : ''}
        ${it.targetApp?.url || it.firstApp?.url ? `<p class="prec-meta"><a href="${esc((it.targetApp ?? it.firstApp).url)}" target="_blank" rel="noopener">App Store ↗</a></p>` : ''}
        ${factsLine(it)}
        ${it.journey?.whatItTook ? `<p style="margin-top:8px"><b>What it took:</b> ${esc(it.journey.whatItTook)}</p>` : ''}
        ${it.journey?.lessons?.length ? `<div><b>Lessons</b><ul style="margin:4px 0;padding-left:18px">${it.journey.lessons.slice(0, 2).map((l) => `<li>${esc(l)}</li>`).join('')}</ul></div>` : ''}
      </div>
      <div><div class="eyebrow">How they got here</div>${dated ? keyTimeline(it.timeline) : '<p class="muted">No public history yet: no Wikipedia record of funding, growth or setbacks.</p>'}</div>
    </div>
  </section>`;
}

function viewPrecedents() {
  const p = S.project;
  const pr = p.precedents;
  const target = p.idea.region;
  const here = country(target);
  const head = `<div class="page-head"><div class="eyebrow">Step 2</div><h1>Has it been done?</h1></div>`;
  const running = runningPanel('precedents', 'Looking for who has built this…');
  if (!pr) {
    return head + (running || `<div class="card empty"><p>Not checked yet.</p><button class="btn btn-primary" data-action="run-precedents">Check now</button></div>`);
  }
  const nearest = pr.items.find((i) => i.name === pr.nearest) ?? pr.items[0];
  const documented = pr.nearestDocumented ? pr.items.find((i) => i.name === pr.nearestDocumented) : null;
  const others = pr.items.filter((i) => i !== nearest && i !== documented);
  const maxR = Math.max(1, ...pr.markets.flatMap((m) => m.apps.map((a) => a.ratings)));
  const needsDiff = ['already_solved', 'crowded_with_gaps'].includes(pr.verdict);
  const diff = p.differentiation;
  const g = pr.localGap;

  // The three answers a founder actually wants, computed from verified data.
  const abroad = pr.provenElsewhere.length
    ? pr.provenElsewhere.map((x) => x.name)
    : pr.items.filter((i) => i.verified && i.country !== target && i.similarity >= 4).map((i) => i.name);
  const inMkt = pr.incumbentsInYourMarket.length
    ? ['yes', 'Yes', pr.incumbentsInYourMarket.join(', ')]
    : pr.reportedInYourMarket?.length
      ? ['maybe', 'Unclear', `${pr.reportedInYourMarket.join(', ')} (unverified)`]
      : ['no', 'No', pr.listedOnlyInYourMarket?.length ? `${pr.listedOnlyInYourMarket.map((x) => x.name).join(', ')}: app listed, not operating` : 'No verified player found'];
  const whyTitle = pr.verdict === 'already_solved' ? `What it took to win in ${here}`
    : `What has held it back in ${here} so far`;
  const comp = pr.signals.score < 25 ? ['Low', 'yes'] : pr.signals.score < 60 ? ['Medium', 'maybe'] : ['High', 'bad'];
  const nBig = pr.signals.bigAppsInTarget?.length ?? 0, nDirect = pr.signals.directInTarget?.length ?? 0;
  const norm = (x) => String(x ?? '').toLowerCase().replace(/[^a-z]/g, '');

  return head + running + `
  ${running ? '' : `<div class="row meta-row"><span>Checked ${new Date(pr.runAt).toLocaleDateString()}</span><span class="spacer"></span><button class="btn btn-ghost btn-sm" data-action="rerun-precedents">↻ Re-check</button></div>`}
  <section class="answers v-${pr.verdict}">
    <div class="ans"><div class="ans-q">Done elsewhere?</div><div class="ans-a ${abroad.length ? 'yes' : 'no'}">${abroad.length ? 'Yes' : 'No'}</div><div class="ans-d">${abroad.length ? esc(abroad.slice(0, 3).join(', ')) : 'No close match found'}</div></div>
    <div class="ans"><div class="ans-q">Done in ${esc(here)}?</div><div class="ans-a ${inMkt[0]}">${inMkt[1]}</div><div class="ans-d">${esc(inMkt[2])}</div></div>
    <div class="ans" title="Score ${pr.signals.score}/100. Counts verified players already operating in ${esc(here)} (25 pts each), apps with 1,000+ ratings in the ${esc(here)} App Store (12 each), and proven players abroad (5 each, max 20).">
      <div class="ans-q">Competition in ${esc(here)}</div><div class="ans-a ${comp[1]}">${comp[0]}</div>
      <div class="ans-d">${nDirect} verified player${nDirect === 1 ? '' : 's'} · ${nBig} big local app${nBig === 1 ? '' : 's'}</div></div>
    <div class="ans-head"><h2>${esc(pr.headline)}</h2>${pr.verdictCorrected ? `<p class="guard">⚖️ ${esc(pr.verdictCorrected)}</p>` : ''}</div>
  </section>

  ${g ? `<section class="why section">
    <div class="why-q">${esc(whyTitle)}</div>
    <p class="why-a">${esc(g.answer)}</p>
    ${g.reasons.length ? `<div class="reasons">${g.reasons.map((r) => { const same = !r.kind || norm(r.label) === norm(r.kind) || norm(r.label) === norm(pretty(r.kind)); return `<div class="reason">${same ? '' : `<span class="r-kind">${esc(pretty(r.kind))}</span>`}<b>${esc(same ? r.label.replace(/^./, (c) => c.toUpperCase()) : r.label)}</b><span>${esc(r.detail)}</span></div>`; }).join('')}</div>` : ''}
    <div class="why-foot">
      ${g.substitute ? `<div><span class="why-k">Instead, people use</span>${esc(g.substitute)}</div>` : ''}
      ${g.wouldWorkIf ? `<div><span class="why-k">Could work if</span>${esc(g.wouldWorkIf)}</div>` : ''}
    </div>
    <div class="why-note">AI's read, not fact. These become assumptions you test next.</div>
  </section>` : ''}

  ${nearest ? journeyCard(nearest, 'Closest match') : ''}
  ${documented ? journeyCard(documented, 'Closest with a public track record', `${esc(nearest.name)} has no public history.`) : ''}

  ${pr.provenElsewhere.length ? `<section class="section card"><h3>Worked elsewhere</h3>
    <table class="mini-table"><thead><tr><th>Company</th><th>Why it worked</th><th>Why it hasn't transferred yet</th></tr></thead><tbody>
    ${pr.provenElsewhere.map((x) => `<tr><td><b>${flag(x.country)} ${esc(x.name)}</b></td><td>${esc(x.whyItWorked)}</td><td class="warn-t">${esc(x.transferRisk)}</td></tr>`).join('')}
    </tbody></table></section>` : ''}

  <section class="section grid-2">
    <div class="card"><h3>Gaps you could attack</h3>${pr.openAngles.length ? `<ul class="tight">${pr.openAngles.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="muted">None found.</p>'}</div>
    <div class="card"><h3>Answer these first</h3><ol class="tight">${pr.hardQuestions.map((x) => `<li>${esc(x)}</li>`).join('')}</ol></div>
  </section>

  <details class="more section"><summary>All ${pr.items.length} companies found <span class="muted">· ${pr.items.filter((i) => i.verified).length} verified</span></summary>
    <div class="grid-3" style="margin-top:12px">${others.map((it) => `<div class="card prec">
      <div class="prec-head"><div class="prec-name">${flag(it.country)} ${esc(it.name)}</div>${it.verified ? `<span class="chip chip-ok" title="Verified via ${esc(it.verifiedBy.join(', '))}">✓</span>` : '<span class="chip chip-warn" title="From model memory, not found on Wikipedia or the App Store">unverified</span>'}</div>
      <div class="prec-meta">${esc(pretty(it.relation))} · ${simDots(it.similarity)} ${outcomeChip(it.journey?.outcome)}</div>
      ${factsLine(it)}
      ${it.timeline?.length ? `<details class="ctx"><summary>Journey (${it.timeline.length})</summary><div style="white-space:normal;background:none;padding:6px 0 0">${timelineHtml(it.timeline, 10)}</div></details>` : ''}
      ${it.wiki ? `<a href="${esc(it.wiki.url)}" target="_blank" rel="noopener" style="font-size:13px">Wikipedia ↗</a>` : ''}
    </div>`).join('')}</div>
  </details>

  <details class="more"><summary>App Store, by country <span class="muted">· ${pr.markets.length} markets</span></summary>
    <table class="market-table" style="margin-top:10px"><tbody>
    ${pr.markets.map((m) => `<tr class="${m.country === target ? 'target' : ''}"><td style="width:170px">${flag(m.country)} ${esc(m.countryName)}</td>
      <td>${m.apps.length ? m.apps.slice(0, 4).map((a) => `<div><span class="bar" style="width:${Math.max(3, Math.round((Math.log10(a.ratings + 1) / Math.log10(maxR + 1)) * 120))}px"></span><a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.name)}</a> <span class="muted">· ${fmt(a.ratings)} ratings</span></div>`).join('') : '<span class="muted">—</span>'}</td></tr>`).join('')}
    </tbody></table>
  </details>

  <section class="checkpoint">
    <span class="checkpoint-tag">◆ Your turn</span>
    <h2>${needsDiff ? 'Why will you win against them?' : 'What is your angle?'}</h2>
    <p class="muted">${needsDiff ? 'Required. An investor-style agent will push back.' : 'Optional.'}</p>
    ${runningPanel('differentiation', 'Reading your answer like a skeptical investor…')}
    <label class="field" style="margin-top:10px"><textarea id="diffText" rows="3" placeholder="Unlike ${esc(nearest?.name ?? 'them')}, we…">${esc(diff?.statement ?? '')}</textarea></label>
    <div class="row" style="margin-top:10px"><button class="btn" data-action="challenge">${diff?.challenge ? 'Challenge again' : 'Challenge my edge'}</button></div>
    ${diff?.challenge ? `<div class="card" style="margin-top:14px">
      <div class="row"><span class="chip chip-info">${esc(pretty(diff.challenge.type))}</span>
      <span class="chip ${diff.challenge.copyability === 'easy' ? 'chip-bad' : diff.challenge.copyability === 'hard' ? 'chip-ok' : 'chip-warn'}">${esc(diff.challenge.copyability)} to copy</span></div>
      <p style="margin-top:10px">${esc(diff.challenge.whyCopyable)}</p>
      <ol class="tight">${diff.challenge.challenges.map((c) => `<li>${esc(c)}</li>`).join('')}</ol>
      <p><b>Stronger if:</b> ${esc(diff.challenge.whatWouldMakeItStronger)}</p>
      <p><b>Test:</b> <i>${esc(diff.challenge.testableClaim)}</i></p>
    </div>` : ''}
    ${diff?.challenge || !needsDiff ? `<label class="field" style="margin-top:14px"><span class="field-label">${needsDiff ? 'Your reply *' : 'Notes (optional)'}</span>
      <textarea id="diffResponse" rows="2" placeholder="${needsDiff ? 'Which point is fair? What will you test first?' : ''}">${esc(diff?.founderResponse ?? '')}</textarea></label>
      <div class="row" style="margin-top:10px"><button class="btn btn-primary" data-action="acknowledge">Continue →</button>
      ${diff?.acknowledgedAt ? '<span class="chip chip-ok">done</span>' : ''}</div>` : ''}
  </section>`;
}

// ------------------------------------------------------------ ASSUMPTIONS
function draft() {
  if (!S.draft) {
    S.draft = structuredClone(S.project.assumptions);
    let filled = false;
    for (const a of S.draft) if (a.selected && !(a.killCriterion ?? '').trim() && a.suggestedKillCriterion) { a.killCriterion = a.suggestedKillCriterion; filled = true; }
    if (filled) scheduleSave();
  }
  return S.draft;
}
function scheduleSave() {
  S.editSeq = (S.editSeq ?? 0) + 1;
  const tag = $('#saveTag'); if (tag) tag.textContent = 'Saving…';
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(saveAssumptions, 500);
}
async function saveAssumptions() {
  clearTimeout(S.saveTimer);
  if (!S.draft) return;
  if (S.project.job?.status === 'running') { S.saveTimer = setTimeout(saveAssumptions, 3000); return; } // server is busy: retry, keep edits
  const seq = S.editSeq ?? 0;
  try {
    const p = await api(`/api/projects/${S.project.id}/assumptions`, { method: 'PUT', body: { assumptions: S.draft } });
    S.project = p;
    if ((S.editSeq ?? 0) === seq) {
      // No edits since this save started: adopt server ids (for rows added by the founder).
      const byId = new Map(p.assumptions.map((a) => [a.id, a]));
      if (S.draft.some((a) => !byId.has(a.id))) S.draft = structuredClone(p.assumptions);
      S.savedSeq = seq;
    }
    renderShell();
    const tag = $('#saveTag'); if (tag) tag.textContent = (S.editSeq ?? 0) === seq ? 'Saved' : 'Saving…';
  } catch (e) {
    fail(e);
  }
}
const unsaved = () => (S.editSeq ?? 0) !== (S.savedSeq ?? 0);

// Risk = impact × uncertainty. The founder sets it with one simple choice.
const RISK_LEVELS = { high: [5, 4], medium: [3, 3], low: [2, 2] };
const riskLevel = (a) => { const r = (a.impact ?? 3) * (a.uncertainty ?? 3); return r >= 16 ? 'high' : r >= 9 ? 'medium' : 'low'; };
const needsKill = (a) => a.selected && (a.killCriterion ?? '').trim().length < 8;

function viewAssumptions() {
  const p = S.project;
  const head = `<div class="page-head"><div class="eyebrow">Step 3</div><h1>What must be true?</h1>
    <p>Tick the riskiest (up to 5). For each, say when you'd drop it.</p></div>`;
  const running = runningPanel('assumptions', 'Listing what must be true…');
  if (!p.assumptions.length) {
    return head + (running || `<div class="card empty"><p>Nothing listed yet.</p><button class="btn btn-primary" data-action="run-assumptions">List my assumptions</button></div>`);
  }
  const list = draft();
  // Riskiest first: that's what the founder should look at.
  if (!S.aOrder || S.aOrderFor !== p.id) {
    S.aOrder = list.map((a, i) => [a, i]).sort((x, y) => (y[0].impact * y[0].uncertainty) - (x[0].impact * x[0].uncertainty) || x[1] - y[1]).map(([a]) => a.id);
    S.aOrderFor = p.id;
  }
  const pos = (a) => { const i = S.aOrder.indexOf(a.id); return i < 0 ? 1e6 + list.indexOf(a) : i; };
  const sorted = list.map((a) => [a]).sort((x, y) => pos(x[0]) - pos(y[0]));
  const busy = p.job?.status === 'running';
  const ivs = S.project.interviews ?? [];
  return head + running + runningPanel('research', 'Searching and checking quotes…') + `
  ${busy ? '<div class="notice" style="margin-bottom:10px">An agent is running. Your edits are kept and saved when it finishes.</div>' : ''}
  <section class="a-list">
    ${sorted.map(([a]) => assumptionRow(a)).join('')}
    <div class="a-foot"><button class="btn-link" data-action="add-assumption">+ Add your own</button><span class="spacer"></span><button class="btn-link" data-action="run-assumptions">↻ Regenerate</button></div>
  </section>
  <details class="plain section"><summary>Interview notes <span class="muted">· optional${ivs.length ? ` · ${ivs.length} added` : ''}</span></summary>
    ${ivs.map((iv) => `<div class="row" style="padding:6px 0;border-bottom:1px solid var(--line-2)"><b>${esc(iv.title)}</b><span class="spacer"></span><button class="btn-link" data-action="del-interview" data-iv="${esc(iv.id)}" style="color:var(--ink-3)">remove</button></div>`).join('')}
    <div class="grid-2" style="grid-template-columns:1fr 3fr;margin-top:10px"><input type="text" id="ivTitle" placeholder="Who (e.g. Marie, café owner)" />
      <textarea id="ivText" rows="3" placeholder="Paste your notes: Q: … A: …"></textarea></div>
    <div class="row" style="margin-top:8px"><button class="btn btn-ghost btn-sm" data-action="add-interview">Add</button></div>
  </details>
  <div class="action-bar" id="aBar">${assumptionBar()}</div>`;
}

function assumptionBar() {
  const p = S.project;
  const sel = draft().filter((a) => a.selected);
  const missing = sel.filter(needsKill).length;
  const status = !sel.length ? 'Tick at least one assumption'
    : missing ? `${sel.length} picked · <b style="color:#ffcf70">${missing} need${missing === 1 ? 's' : ''} a "drop it if"</b>`
    : `${sel.length} picked · <b style="color:#7ee2a8">ready</b>`;
  return `<span>${status}</span><span class="save-tag" id="saveTag">${unsaved() ? 'Saving…' : 'Saved'}</span><span class="spacer"></span>
    ${p.research ? '<button class="btn btn-ghost" data-action="goto-evidence">See current evidence</button>' : ''}
    <button class="btn btn-primary" data-action="run-research">${p.research ? 'Collect again' : 'Collect evidence'} →</button>`;
}

function adjustBody(a) {
  const full = S.explainId === a.id;
  const q = (long, short) => (full ? long : `<span title="${esc(long.replace(/<[^>]+>/g, ''))}">${short}</span>`);
  return `<div class="adv-body ${full ? '' : 'compact'}">
    <div class="adv-q adv-wide"><span>${q('How risky is this assumption for your business?', 'Risk')}</span>
      <div class="seg">${['high', 'medium', 'low'].map((l) => `<button class="${riskLevel(a) === l ? 'on' : ''}" data-action="set-risk" data-level="${l}">${l[0].toUpperCase() + l.slice(1)}</button>`).join('')}</div></div>
    <label class="adv-q"><span>${q('How confident are you <b>today</b> that this is true?', 'Confidence today')} <b class="val"><span data-out="prior">${a.prior}</span>%</b></span>
      <input type="range" min="5" max="95" step="5" data-field="prior" value="${a.prior}" /></label>
    <label class="adv-q"><span>${q('Count it as disproved if, after the evidence, your confidence ends below', 'Disproved below')} <b class="val"><span data-out="killThreshold">${a.killThreshold}</span>%</b></span>
      <input type="range" min="5" max="90" step="5" data-field="killThreshold" value="${a.killThreshold}" /></label>
    ${full ? '<p class="adv-hint adv-wide">Each piece of evidence you accept in the next step moves your confidence up or down from where you start today.</p>' : ''}
    <label class="adv-q"><span>${q('If this turns out to be false, how much does it hurt?', 'Impact if false')}</span>
      <select data-field="impact">${[[1, 'Barely matters'], [2, 'A little'], [3, 'Noticeably'], [4, 'Badly'], [5, 'It kills the business']].map(([n, t]) => `<option value="${n}" ${n === a.impact ? 'selected' : ''}>${n} · ${t}</option>`).join('')}</select></label>
    <label class="adv-q"><span>${q('How much do you already know about it?', 'What you know')}</span>
      <select data-field="uncertainty">${[[1, 'I know it is true'], [2, 'Fairly sure'], [3, 'Some signals'], [4, 'Mostly guessing'], [5, 'No idea']].map(([n, t]) => `<option value="${n}" ${n === a.uncertainty ? 'selected' : ''}>${n} · ${t}</option>`).join('')}</select></label>
  </div>`;
}

function assumptionRow(a) {
  return `<div class="a-item ${a.selected ? 'selected' : ''} ${needsKill(a) ? 'needs' : ''}" data-aid="${esc(a.id)}">
    <input type="checkbox" data-field="selected" ${a.selected ? 'checked' : ''} aria-label="Test this" />
    <div class="a-body">
      <textarea class="a-stmt" data-field="statement" rows="1">${esc(a.statement)}</textarea>
      ${a.selected ? `<div class="a-kill"><span class="a-kill-l">Drop if</span>
        <input type="text" class="a-kill-in" data-field="killCriterion" value="${esc(a.killCriterion)}" placeholder="${esc(a.suggestedKillCriterion || 'e.g. fewer than 3 of 10 people pay for this today')}" />
      <details class="adv" data-adv="${esc(a.id)}" ${S.openAdj?.has(a.id) ? 'open' : ''}><summary>Adjust</summary>${adjustBody(a)}
      </details></div>` : ''}
    </div>
    <div class="a-meta"><button class="a-del" data-action="del-assumption" title="Remove" aria-label="Remove">✕</button></div>
  </div>`;
}

// ------------------------------------------------------------ EVIDENCE
function confBar(a, c) {
  const pos = (v) => `${Math.max(1, Math.min(99, v))}%`;
  return `<div class="conf" title="Confidence">
    <span class="kill" style="left:${pos(a.killThreshold)}"></span>
    <span class="prior" style="left:${pos(c.prior)}" title="Your prior: ${c.prior}%"></span>
    ${c.ifAllPendingAccepted !== c.value ? `<span class="preview" style="left:${pos(c.ifAllPendingAccepted)}" title="If you accepted everything pending: ${c.ifAllPendingAccepted}%"></span>` : ''}
    <span class="now" style="left:${pos(c.value)}" title="Now: ${c.value}%"></span></div>
  <div class="conf-legend"><span>◌ where you started: ${c.prior}%</span><span>● your confidence now: ${c.value}%</span>${c.ifAllPendingAccepted !== c.value ? `<span style="color:var(--accent)">◌ if all pending accepted: ${c.ifAllPendingAccepted}%</span>` : ''}<span style="color:var(--red)">| disproved below ${a.killThreshold}%</span></div>`;
}

function viewEvidence() {
  const p = S.project;
  const head = `<div class="page-head"><div class="eyebrow">Step 4</div><h1>Judge the evidence</h1>
    <p>Every quote is checked word for word against its source. Only what you accept counts.</p></div>`;
  const running = runningPanel('research', 'Searching and checking quotes…');
  if (!p.research) return head + (running || '<div class="card empty">No evidence yet.</div>');
  const sel = p.assumptions.filter((a) => a.selected);
  if (!S.evTab || !sel.some((a) => a.id === S.evTab)) S.evTab = sel[0]?.id;
  const a = sel.find((x) => x.id === S.evTab);
  if (!a) return head + '<div class="card empty">No assumption selected. Go back to Assumptions.</div>';
  const st = p.research.stats;
  const c = p.ledger[a.id];
  const all = p.evidence.filter((e) => e.assumptionId === a.id);
  const counts = { pending: all.filter((e) => !e.founderVerdict).length, accepted: all.filter((e) => e.founderVerdict === 'accepted').length, rejected: all.filter((e) => e.founderVerdict === 'rejected').length, all: all.length };
  const shown = all.filter((e) => S.evFilter === 'all' || (S.evFilter === 'pending' ? !e.founderVerdict : e.founderVerdict === S.evFilter))
    .sort((x, y) => (x.stance === 'contradicts' ? -1 : 1) - (y.stance === 'contradicts' ? -1 : 1) || (x.strength === 'strong' ? -1 : 1) - (y.strength === 'strong' ? -1 : 1));
  const sk = p.skeptics?.[a.id];
  return head + running + `
  <div class="row" style="margin-bottom:14px">
    <span class="chip chip-quiet">${fmt(st.docsFetched)} docs read</span>
    <span class="chip chip-quiet">${fmt(st.candidates)} quotes proposed</span>
    <span class="chip chip-ok">${fmt(st.verified)} quotes verified</span>
    <span class="chip ${st.discarded ? 'chip-bad' : 'chip-quiet'}" title="Quotes the model produced that do not exist in the source: removed automatically">${fmt(st.discarded)} fake quotes removed</span>
    ${Object.entries(st.bySource).map(([k, v]) => `<span class="chip">${esc(k)}: ${v}</span>`).join('')}
  </div>
  <div class="tabs">${sel.map((x, i) => `<button class="tab ${x.id === a.id ? 'active' : ''}" data-action="ev-tab" data-aid="${x.id}">A${i + 1} · ${p.ledger[x.id].value}%</button>`).join('')}</div>
  <section class="card">
    <div class="ledger-head">
      <div><div class="eyebrow">${esc(a.category)}</div><h2>${esc(a.statement)}</h2>
        <p class="muted" style="margin-top:6px">Drop if: <b style="color:var(--ink)">${esc(a.killCriterion)}</b></p></div>
      <div><div class="row" style="align-items:baseline"><span class="conf-num">${c.value}%</span><span class="muted">${c.supports} for · ${c.contradicts} against · ${c.strong} strong</span></div>
        <div style="margin-top:14px">${confBar(a, c)}</div></div>
    </div>
  </section>
  ${sk ? `<section class="skeptic section"><strong>🗣 The skeptic's case</strong><p style="margin-top:6px">${esc(sk.counterCase)}</p>
    <p style="font-size:14px"><b>Source bias:</b> ${esc(sk.sourceBias)}</p><p style="font-size:14px"><b>Missing evidence:</b> ${esc(sk.missingEvidence)}</p>
    <p style="font-size:14px;margin:0"><b>Ask in your next interview:</b> "${esc(sk.interviewQuestion)}"</p></section>` : ''}
  <section class="section">
    <div class="row" style="margin-bottom:10px">${['pending', 'accepted', 'rejected', 'all'].map((f) => `<button class="btn btn-sm ${S.evFilter === f ? '' : 'btn-ghost'}" data-action="ev-filter" data-f="${f}">${f} (${counts[f]})</button>`).join('')}
      <span class="spacer"></span>${counts.pending ? `<span class="muted" style="font-size:13px">Counter-evidence is shown first.</span>` : ''}</div>
    ${shown.length ? shown.map(evidenceCard).join('') : `<div class="card empty">${all.length ? 'Nothing in this filter.' : 'Nothing found publicly. Interviews are your next step.'}</div>`}
  </section>
  <div class="row section"><span class="spacer"></span><button class="btn btn-primary" data-action="goto-decision">Go to decision →</button></div>`;
}

function evidenceCard(e) {
  const stanceChip = e.stance === 'supports' ? '<span class="chip chip-ok">supports</span>' : '<span class="chip chip-bad">contradicts</span>';
  return `<article class="ev ${e.founderVerdict ?? ''}" data-eid="${e.id}">
    <div class="ev-meta">${stanceChip}
      <span class="chip ${e.strength === 'strong' ? 'chip-strong' : ''}" title="${e.strength === 'strong' ? 'Behaviour: what people did or paid' : 'Words: what people say or imagine'}">${e.strength}</span>
      <span class="chip chip-quiet">${esc(pretty(e.signal))}</span>
      ${e.relevance === 'proxy' ? '<span class="chip chip-quiet" title="Indirect evidence: same customer, behaviour or alternatives, not your exact claim. Counts 60%.">proxy</span>' : '<span class="chip chip-info" title="About exactly this customer and claim">direct</span>'}
      ${e.foundBy === 'disconfirm' ? '<span class="chip chip-violet" title="Found by a search designed to disprove the assumption">found by skeptic search</span>' : ''}
      ${e.originalStance ? `<span class="chip chip-warn">you re-read this as ${esc(e.stance)}</span>` : ''}
      <span class="spacer"></span>
      ${e.source.url ? `<a href="${esc(e.source.url)}" target="_blank" rel="noopener">${esc(e.sourceType)} · ${esc(host(e.source.url))} ↗</a>` : `<span>${esc(e.source.title)}</span>`}
      ${e.source.date ? `<span>${esc(e.source.date)}</span>` : ''}
      <span title="Quote matched in source (${esc(e.verifyMethod)})">✓ in source</span>
    </div>
    <p class="ev-quote">${esc(e.quote)}</p>
    <p class="muted" style="font-size:13px;margin:0">${esc(e.rationale)}</p>
    <details class="ctx"><summary>Context: ${esc(e.source.title ?? '')}</summary><div>${esc(e.context)}</div></details>
    <div class="ev-actions">
      <button class="btn btn-sm btn-accept ${e.founderVerdict === 'accepted' ? 'on' : ''}" data-action="verdict" data-v="accepted">✓ Accept</button>
      <button class="btn btn-sm btn-reject ${e.founderVerdict === 'rejected' ? 'on' : ''}" data-action="verdict" data-v="rejected">✕ Reject</button>
      <button class="btn btn-sm btn-ghost" data-action="flip" title="You read this quote the other way">⇄ It actually ${e.stance === 'supports' ? 'contradicts' : 'supports'}</button>
      ${e.founderVerdict ? '<button class="btn-link" data-action="verdict" data-v="" style="font-size:13px">undo</button>' : ''}
      <input type="text" data-action="note" placeholder="Why? (optional, goes in the memo)" value="${esc(e.founderNote)}" />
    </div>
  </article>`;
}

// ------------------------------------------------------------ DECISION
function viewDecision() {
  const p = S.project;
  const sel = p.assumptions.filter((a) => a.selected);
  const d = p.decision;
  const head = `<div class="page-head"><div class="eyebrow">Step 5</div><h1>Your call.</h1>
    <p>Decide first. We then check it against your own kill rules.</p></div>`;
  const ledger = `<section class="card"><h3>The ledger</h3><table class="ledger-table" style="margin-top:8px"><thead><tr><th>Assumption</th><th>Prior → now</th><th>For / against</th><th>Kill line</th><th></th></tr></thead><tbody>
    ${sel.map((a) => { const c = p.ledger[a.id]; const dead = c.value < a.killThreshold; return `<tr><td>${esc(a.statement)}</td><td><b>${c.prior}% → ${c.value}%</b></td><td>${c.supports} / ${c.contradicts}</td><td>${a.killThreshold}%</td><td>${c.accepted === 0 ? '<span class="chip">no evidence</span>' : dead ? '<span class="chip chip-bad">below kill line</span>' : '<span class="chip chip-ok">alive</span>'}</td></tr>`; }).join('')}
  </tbody></table></section>`;
  const running = runningPanel('decision', 'Checking your call and writing the memo…');
  const form = `<section class="checkpoint"><span class="checkpoint-tag">◆ Human decision</span>
    <div class="choice" style="margin-top:8px">
      ${[['go', 'GO', 'Build the next step'], ['pivot', 'PIVOT', 'Change a core assumption'], ['kill', 'KILL', 'Stop and move on']].map(([v, l, s]) => `<label><input type="radio" name="choice" value="${v}" ${d?.choice === v ? 'checked' : ''} /><strong>${l}</strong><span class="muted" style="font-size:13px">${s}</span></label>`).join('')}
    </div>
    <label class="field" style="margin-top:12px"><span class="field-label">Why? In your own words *</span>
      <textarea id="rationale" rows="5" placeholder="What convinced you? What are you still unsure about?">${esc(d?.rationale ?? '')}</textarea></label>
    <div class="row" style="margin-top:10px"><button class="btn btn-primary" data-action="decide">Record my decision and check it</button></div>
  </section>`;
  if (!d || S.editingDecision) return head + ledger + running + (running ? '' : form);
  const m = d.memo;
  return head + ledger + running + `
  <section class="section card">
    <div class="row"><span class="eyebrow" style="margin:0">Your decision</span><span class="chip chip-strong">${esc(d.choice.toUpperCase())}</span><span class="muted" style="font-size:13px">${new Date(d.decidedAt).toLocaleString()}</span>
      <span class="spacer"></span><button class="btn btn-ghost btn-sm" data-action="edit-decision">Revise</button>
      <a class="btn btn-sm" href="/api/projects/${p.id}/memo.md">Download memo (.md)</a></div>
    <p style="margin-top:10px;font-family:var(--serif);font-size:17px">"${esc(d.rationale)}"</p>
  </section>
  <section class="section"><h2>Consistency check</h2><p class="muted">Computed from your own rules.</p>
    ${d.mismatches.length ? d.mismatches.map((x) => `<div class="mm mm-${x.severity}">${x.severity === 'high' ? '⚠️' : x.severity === 'warn' ? '△' : 'ℹ︎'} ${esc(x.text)}</div>`).join('') : '<div class="mm mm-info">✓ Your decision is consistent with your kill criteria and the evidence you accepted.</div>'}
  </section>
  <section class="section grid-2">
    <div class="card md"><h3>Memo</h3><p style="margin-top:8px">${esc(m.summary)}</p>
      ${m.strongestEvidence?.length ? `<h4>Strongest evidence</h4><ul>${m.strongestEvidence.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      ${m.biggestUnknowns?.length ? `<h4>Biggest unknowns</h4><ul>${m.biggestUnknowns.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      ${m.nextExperiments?.length ? `<h4>Cheap experiments for this week</h4><ul>${m.nextExperiments.map((x) => `<li><b>${esc(x.experiment)}</b><br><span class="muted">${esc(x.assumption)} · success = ${esc(x.successSignal)}</span></li>`).join('')}</ul>` : ''}
    </div>
    <div class="card md"><h3>Next interview script</h3>
      <p style="margin-top:8px"><b>Who:</b> ${esc(m.interviewScript?.whoToTalkTo)}</p>
      <p><b>Opening:</b> ${esc(m.interviewScript?.opening)}</p>
      <ol>${(m.interviewScript?.questions ?? []).map((q) => `<li>${esc(q)}</li>`).join('')}</ol>
      <h4>Red flags: weak answers to watch for</h4><ul>${(m.interviewScript?.redFlagsToListenFor ?? []).map((q) => `<li>${esc(q)}</li>`).join('')}</ul>
    </div>
  </section>
  ${timeSavedCard(p)}`;
}

function timeSavedCard(p) {
  const t = p.timings ?? {};
  const agentMin = Object.values(t).reduce((s, x) => s + (x?.ms ?? 0), 0) / 60000;
  const docs = p.research?.stats?.docsFetched ?? 0;
  const precedents = p.precedents?.items?.length ?? 0;
  const markets = p.precedents?.markets?.length ?? 0;
  // Manual baseline (documented in README / Time-Saved Report): 10 min per precedent researched,
  // 4 min per market scanned, 1.5 min per document read and annotated, 60 min synthesis.
  const manualMin = precedents * 10 + markets * 4 + docs * 1.5 + 60;
  return `<section class="section card"><h3 title="Manual baseline: 10 min per company researched (${precedents}), 4 min per market (${markets}), 1.5 min per document (${docs}), plus 60 min synthesis. Your review time is not counted.">Time saved (estimate) ⓘ</h3>
    <div class="row" style="gap:28px;margin-top:8px"><div><div class="conf-num">${Math.round(manualMin / 6) / 10} h</div><span class="muted">by hand</span></div>
    <div><div class="conf-num">${Math.max(0.1, Math.round(agentMin * 10) / 10)} min</div><span class="muted">agent run time</span></div>
    <div><div class="conf-num">${fmt(p.usage.promptTokens + p.usage.completionTokens)}</div><span class="muted">free-tier tokens (${p.usage.calls} calls)</span></div></div></section>`;
}

// ------------------------------------------------------------ events
main.addEventListener('submit', async (ev) => {
  if (ev.target.id !== 'ideaForm') return;
  ev.preventDefault();
  const body = Object.fromEntries(new FormData(ev.target).entries());
  const btn = ev.target.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const p = await api('/api/projects', { method: 'POST', body });
    S.ideaDraft = null;
    S.project = p;
    S.logs = [];
    openStream(p.id);
    await api(`/api/projects/${p.id}/run/precedents`, { method: 'POST', body: {} });
    S.project.job = { step: 'precedents', status: 'running' };
    go('precedents', p.id);
    setActivity(true, true);
  } catch (e) {
    fail(e);
    btn.disabled = false;
  }
});

main.addEventListener('click', async (ev) => {
  const t = ev.target.closest('[data-action]');
  if (!t) return;
  const action = t.dataset.action;
  const p = S.project;
  const id = p?.id;
  const aRow = t.closest('[data-aid]');
  const evEl = t.closest('[data-eid]');
  switch (action) {
    case 'example': {
      S.ideaDraft = EXAMPLES[Number(t.dataset.i)];
      render();
      break;
    }
    case 'show-activity': setActivity(true); break;
    case 'run-precedents': runJob(`/api/projects/${id}/run/precedents`); break;
    case 'rerun-precedents':
      if (!confirm('Re-check? Your answer stays; the challenge will be redone.')) break;
      runJob(`/api/projects/${id}/run/precedents`);
      break;
    case 'challenge': runJob(`/api/projects/${id}/differentiation`, { statement: $('#diffText').value }); break;
    case 'acknowledge': {
      try {
        S.project = await api(`/api/projects/${id}/precedents/acknowledge`, { method: 'POST', body: { founderResponse: $('#diffResponse')?.value ?? '' } });
        if (!S.project.assumptions.length) await runJob(`/api/projects/${id}/run/assumptions`);
        go('assumptions');
      } catch (e) { fail(e); }
      break;
    }
    case 'run-assumptions':
      if (p.assumptions.length && !confirm('Regenerate assumptions? This replaces your current list and any evidence.')) break;
      runJob(`/api/projects/${id}/run/assumptions`);
      break;
    case 'add-assumption': {
      draft().push({ id: 'new_' + Math.random().toString(36).slice(2, 8), statement: 'My assumption: …', category: 'desirability', impact: 3, uncertainty: 3, prior: 50, killThreshold: 30, killCriterion: '', selected: false, origin: 'founder' });
      render();
      await saveAssumptions();
      render();
      break;
    }
    case 'del-assumption': {
      S.draft = draft().filter((a) => a.id !== aRow.dataset.aid);
      S.openAdj?.delete(aRow.dataset.aid);
      if (S.explainId === aRow.dataset.aid) S.explainId = [...(S.openAdj ?? [])][0] ?? null;
      render();
      await saveAssumptions();
      break;
    }
    case 'use-suggestion': {
      const a = draft().find((x) => x.id === aRow.dataset.aid);
      a.killCriterion = a.suggestedKillCriterion;
      render();
      scheduleSave();
      break;
    }
    case 'run-research': {
      const sel = draft().filter((x) => x.selected);
      if (!sel.length) { toast('Tick at least one assumption to test.', true); break; }
      const bad = sel.find(needsKill);
      if (bad) {
        toast('Say when you would drop each ticked assumption.', true);
        const inp = main.querySelector(`[data-aid="${bad.id}"] input[data-field=killCriterion]`);
        inp?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        inp?.focus();
        break;
      }
      await saveAssumptions();
      runJob(`/api/projects/${id}/run/research`);
      break;
    }
    case 'goto-evidence': go('evidence'); break;
    case 'set-risk': {
      const a = draft().find((x) => x.id === aRow.dataset.aid);
      [a.impact, a.uncertainty] = RISK_LEVELS[t.dataset.level];
      (S.openAdj ??= new Set()).add(a.id);
      render();
      scheduleSave();
      break;
    }
    case 'add-interview': {
      const text = $('#ivText').value.trim();
      if (text.length < 50) return toast('Paste at least a few lines of the interview.', true);
      const interviews = [...(p.interviews ?? []), { title: $('#ivTitle').value.trim() || `Interview ${(p.interviews?.length ?? 0) + 1}`, text }];
      try { S.project = await api(`/api/projects/${id}/interviews`, { method: 'PUT', body: { interviews } }); S.draft = null; render(); toast('Interview added. It will be used in the next evidence run.'); } catch (e) { fail(e); }
      break;
    }
    case 'del-interview': {
      const interviews = (p.interviews ?? []).filter((iv) => iv.id !== t.dataset.iv);
      try { S.project = await api(`/api/projects/${id}/interviews`, { method: 'PUT', body: { interviews } }); S.draft = null; render(); } catch (e) { fail(e); }
      break;
    }
    case 'ev-tab': S.evTab = t.dataset.aid; render(); break;
    case 'ev-filter': S.evFilter = t.dataset.f; render(); break;
    case 'verdict': {
      const v = t.dataset.v || null;
      try { S.project = await api(`/api/projects/${id}/evidence/${evEl.dataset.eid}`, { method: 'POST', body: { verdict: v } }); render(); } catch (e) { fail(e); }
      break;
    }
    case 'flip': {
      const e = p.evidence.find((x) => x.id === evEl.dataset.eid);
      const stance = e.stance === 'supports' ? 'contradicts' : 'supports';
      try { S.project = await api(`/api/projects/${id}/evidence/${e.id}`, { method: 'POST', body: { verdict: e.founderVerdict ?? 'accepted', stance } }); render(); } catch (err) { fail(err); }
      break;
    }
    case 'goto-decision': go('decision'); break;
    case 'edit-decision': S.editingDecision = true; render(); break;
    case 'decide': {
      const choice = main.querySelector('input[name=choice]:checked')?.value;
      const rationale = $('#rationale').value;
      if (!choice) return toast('Pick GO, PIVOT or KILL.', true);
      S.editingDecision = false;
      runJob(`/api/projects/${id}/run/decision`, { choice, rationale });
      break;
    }
  }
});

// Adjust panels: remember which are open; explain once, in the first one opened.
main.addEventListener('toggle', (ev) => {
  const d = ev.target;
  if (!d.matches?.('details.adv')) return;
  const id = d.dataset.adv;
  S.openAdj ??= new Set();
  if (!d.open) { S.openAdj.delete(id); return; }
  if (S.openAdj.has(id)) return;
  S.openAdj.add(id);
  if (!S.explainId || !draft().some((x) => x.id === S.explainId)) S.explainId = id;
  const body = d.querySelector('.adv-body');
  if (body) body.outerHTML = adjustBody(draft().find((x) => x.id === id));
}, true);

// Inline edits on assumptions (no re-render while typing)
main.addEventListener('input', (ev) => {
  const el = ev.target;
  const row = el.closest('[data-aid]');
  if (row && el.dataset.field) {
    const a = draft().find((x) => x.id === row.dataset.aid);
    if (!a) return;
    const f = el.dataset.field;
    if (['statement', 'killCriterion'].includes(f)) a[f] = el.value;
    if (f === 'killCriterion') { row.classList.toggle('needs', needsKill(a)); const bar = $('#aBar'); if (bar) bar.innerHTML = assumptionBar(); }
    if (f === 'statement') { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; }
    if (['prior', 'killThreshold'].includes(f)) {
      a[f] = Number(el.value);
      const out = row.querySelector(`[data-out="${f}"]`);
      if (out) out.textContent = el.value;
    }
    scheduleSave();
  }
});
main.addEventListener('change', async (ev) => {
  const el = ev.target;
  const row = el.closest('[data-aid]');
  if (row && el.dataset.field) {
    const a = draft().find((x) => x.id === row.dataset.aid);
    if (!a) return;
    const f = el.dataset.field;
    if (f === 'selected') {
      if (el.checked && draft().filter((x) => x.selected).length >= 5) {
        el.checked = false;
        return toast('Test at most 5 assumptions at once. Focus beats coverage.', true);
      }
      a.selected = el.checked;
      if (a.selected && !(a.killCriterion ?? '').trim() && a.suggestedKillCriterion) a.killCriterion = a.suggestedKillCriterion;
    }
    if (f === 'category') a.category = el.value;
    if (['impact', 'uncertainty'].includes(f)) { a[f] = Number(el.value); (S.openAdj ??= new Set()).add(a.id); }
    if (['selected', 'category', 'impact', 'uncertainty'].includes(f)) {
      render();
      scheduleSave();
    }
  }
  if (el.dataset.action === 'note') {
    const evEl = el.closest('[data-eid]');
    const e = S.project.evidence.find((x) => x.id === evEl.dataset.eid);
    try { S.project = await api(`/api/projects/${S.project.id}/evidence/${e.id}`, { method: 'POST', body: { verdict: e.founderVerdict, note: el.value } }); toast('Note saved'); } catch (err) { fail(err); }
  }
});

$('#steps').addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-step]');
  if (!b || b.disabled) return;
  if (S.saveTimer) await saveAssumptions();
  if (b.dataset.step === 'idea') {
    S.ideaDraft = S.project?.idea;
    location.hash = '#/new';
    return;
  }
  go(b.dataset.step);
});

// ------------------------------------------------------------ boot
(async () => {
  S.health = await api('/api/health').catch(() => ({ providers: [], countries: {} }));
  await route();
})();
