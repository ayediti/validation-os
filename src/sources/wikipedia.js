// Wikipedia + Wikidata: free, citable, structured facts about existing companies.
import { fetchJSON } from '../http.js';
import { normalize, truncate } from '../util.js';

const WP = 'https://en.wikipedia.org/w/api.php';
const WD = 'https://www.wikidata.org/w/api.php';

const COMPANY_HINTS = /(company|startup|platform|service|app|application|website|marketplace|brand|business|firm|retailer|provider|software|subsidiary|corporation|enterprise|conglomerate|unicorn|founded)/i;

/** Find the best Wikipedia page for a company name. Returns {title, url, description, wikidataId} or null. */
export async function findCompanyPage(name, hint = '') {
  const q = `${name} ${hint}`.trim();
  const data = await fetchJSON(`${WP}?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=5&format=json&origin=*`);
  const hits = data?.query?.search ?? [];
  const target = normalize(name);
  for (const h of hits) {
    const t = normalize(h.title.replace(/\(.*?\)/g, ''));
    if (!(t === target || t.startsWith(target + ' ') || target.startsWith(t + ' ') || t.includes(target))) continue;
    const sum = await pageSummary(h.title);
    if (!sum) continue;
    if (sum.type === 'disambiguation') continue;
    const blob = `${sum.description ?? ''} ${sum.extract ?? ''}`;
    if (!COMPANY_HINTS.test(blob)) continue;
    return sum;
  }
  return null;
}

export async function pageSummary(title) {
  try {
    const s = await fetchJSON(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`);
    return {
      title: s.title,
      type: s.type,
      description: s.description ?? '',
      extract: s.extract ?? '',
      url: s.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
      wikidataId: s.wikibase_item ?? null,
    };
  } catch {
    return null;
  }
}

/** Full plain text of a page, History section first when present. */
export async function pageText(title, maxChars = 6500) {
  const data = await fetchJSON(
    `${WP}?action=query&prop=extracts&explaintext=1&exsectionformat=wiki&redirects=1&titles=${encodeURIComponent(title)}&format=json&origin=*`,
  );
  const page = Object.values(data?.query?.pages ?? {})[0];
  const text = page?.extract ?? '';
  if (!text) return '';
  const lead = text.split(/\n==[^=]/)[0];
  const hist = text.match(/\n==\s*(History|Company history|Background|Corporate history)\s*==\n([\s\S]*?)(?=\n==[^=]|$)/i);
  const funding = text.match(/\n==\s*(Funding|Financing|Investment|Acquisitions?|Expansion)\s*==\n([\s\S]*?)(?=\n==[^=]|$)/i);
  let out = lead.trim();
  if (hist) out += '\n\n' + hist[2].trim();
  if (funding) out += '\n\n' + funding[2].trim();
  if (out.length < 1500) out = text;
  // drop "== Heading ==" / "=== 2010s ===" lines so they never leak into quotes
  out = out.split('\n').filter((l) => !/^\s*=+[^=]+=+\s*$/.test(l)).join('\n');
  return truncate(out.replace(/\n{3,}/g, '\n\n'), maxChars);
}

const PROPS = {
  P571: 'inception',
  P576: 'dissolved',
  P17: 'country',
  P159: 'headquarters',
  P112: 'founders',
  P127: 'ownedBy',
  P749: 'parent',
  P1128: 'employees',
  P2139: 'revenue',
  P414: 'stockExchange',
  P856: 'website',
  P452: 'industry',
};

function timeValue(v) {
  const t = v?.time;
  if (!t) return null;
  const m = t.match(/^([+-]\d{4,})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const year = String(Number(m[1]));
  const precision = v.precision ?? 9;
  if (precision >= 11 && m[2] !== '00') return `${year}-${m[2]}-${m[3]}`;
  if (precision >= 10 && m[2] !== '00') return `${year}-${m[2]}`;
  return year;
}

function compact(v) {
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(a >= 1e10 ? 0 : 1).replace(/\.0$/, '') + 'B';
  if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (a >= 1e3) return (v / 1e3).toFixed(0) + 'k';
  return String(v);
}

/** Structured facts from Wikidata, with item labels resolved. */
export async function wikidataFacts(qid) {
  if (!qid) return null;
  const data = await fetchJSON(`${WD}?action=wbgetentities&ids=${qid}&props=claims|labels&languages=en&format=json&origin=*`);
  const ent = data?.entities?.[qid];
  if (!ent) return null;
  const facts = { qid, url: `https://www.wikidata.org/wiki/${qid}` };
  const toResolve = new Set();
  const raw = {};
  for (const [pid, name] of Object.entries(PROPS)) {
    const claims = ent.claims?.[pid] ?? [];
    const vals = [];
    for (const c of claims.slice(0, 4)) {
      const dv = c.mainsnak?.datavalue;
      if (!dv) continue;
      if (dv.type === 'time') vals.push({ kind: 'time', v: timeValue(dv.value) });
      else if (dv.type === 'wikibase-entityid') {
        vals.push({ kind: 'item', v: dv.value.id });
        toResolve.add(dv.value.id);
      } else if (dv.type === 'quantity') {
        const pit = c.qualifiers?.P585?.[0]?.datavalue?.value;
        vals.push({ kind: 'qty', v: Number(dv.value.amount), at: pit ? timeValue(pit) : null, unit: dv.value.unit });
      } else if (dv.type === 'string') vals.push({ kind: 'str', v: dv.value });
    }
    if (vals.length) raw[name] = vals;
  }
  const labels = {};
  const ids = [...toResolve].slice(0, 45);
  if (ids.length) {
    const ld = await fetchJSON(`${WD}?action=wbgetentities&ids=${ids.join('|')}&props=labels&languages=en&format=json&origin=*`);
    for (const [id, e] of Object.entries(ld?.entities ?? {})) labels[id] = e.labels?.en?.value ?? id;
  }
  for (const [name, vals] of Object.entries(raw)) {
    facts[name] = vals.map((x) => {
      if (x.kind === 'item') return labels[x.v] ?? x.v;
      if (x.kind === 'qty') {
        const sym = /Q4916$/.test(x.unit ?? '') ? '€' : /Q4917$/.test(x.unit ?? '') ? '$' : /Q25224$/.test(x.unit ?? '') ? '£' : /Q80524$/.test(x.unit ?? '') ? '₹' : '';
        const n = sym ? compact(x.v) : x.v.toLocaleString('en-US');
        const year = x.at ? String(x.at).slice(0, 4) : null;
        return year ? `${sym}${n} (${year})` : `${sym}${n}`;
      }
      return x.v;
    }).filter(Boolean);
  }
  return facts;
}
