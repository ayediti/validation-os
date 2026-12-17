// Community evidence sources. Each returns normalised "documents":
// { id, type, url, title, date, text, meta }
import { config } from '../config.js';
import { fetchJSON } from '../http.js';
import { stripHtml, truncate, hash } from '../util.js';

const LIM = () => config.limits.docChars;

/** Hacker News via the free Algolia API. kind: 'comment' | 'story' */
export async function hackerNews(query, kind = 'comment', n = 8) {
  const data = await fetchJSON(
    `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=${kind}&hitsPerPage=${n}`,
  );
  return (data?.hits ?? [])
    .map((h) => {
      const text = stripHtml(h.comment_text ?? h.story_text ?? '') || h.title || '';
      return {
        id: 'hn-' + h.objectID,
        type: 'hackernews',
        url: `https://news.ycombinator.com/item?id=${h.objectID}`,
        title: h.story_title ?? h.title ?? 'Hacker News',
        date: h.created_at?.slice(0, 10) ?? null,
        text: truncate(text, LIM()),
        meta: { points: h.points ?? null, query },
      };
    })
    .filter((d) => d.text.length > 40);
}

/** Launch history on HN (Show HN / Launch HN) for a product name. */
export async function hnLaunches(name, n = 5) {
  const data = await fetchJSON(
    `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(name)}&tags=story&hitsPerPage=${n}`,
  );
  return (data?.hits ?? []).map((h) => ({
    title: h.title,
    date: h.created_at?.slice(0, 10),
    points: h.points,
    comments: h.num_comments,
    url: `https://news.ycombinator.com/item?id=${h.objectID}`,
  }));
}

// Only real, active Stack Exchange sites (an invalid site name makes the API return 400).
export const SE_SITES = [
  'stackoverflow', 'superuser', 'softwarerecs', 'webapps', 'money', 'workplace', 'pm', 'ux', 'freelancing',
  'law', 'parenting', 'cooking', 'travel', 'fitness', 'academia', 'diy', 'gardening', 'pets', 'expatriates',
  'languagelearning', 'french', 'english', 'cseducators', 'matheducators', 'android', 'apple', 'security',
  'datascience', 'webmasters', 'bicycles', 'outdoors', 'interpersonal', 'lifehacks', 'homebrew', 'sustainability',
];

/** Stack Exchange full-text search (free, keyless, 300 req/day/IP). */
export async function stackExchange(query, site = 'stackoverflow', n = 6) {
  if (site === 'personalfinance') site = 'money';
  if (!SE_SITES.includes(site)) return [];
  const data = await fetchJSON(
    `https://api.stackexchange.com/2.3/search/excerpts?order=desc&sort=relevance&q=${encodeURIComponent(query)}&site=${site}&pagesize=${n}&filter=default`,
  );
  return (data?.items ?? [])
    .map((it) => ({
      id: `se-${site}-${it.question_id ?? ''}-${it.answer_id ?? ''}`,
      type: 'stackexchange',
      url: it.answer_id
        ? `https://${site}.stackexchange.com/a/${it.answer_id}`.replace('stackoverflow.stackexchange.com', 'stackoverflow.com').replace('superuser.stackexchange.com', 'superuser.com')
        : `https://${site}.stackexchange.com/q/${it.question_id}`.replace('stackoverflow.stackexchange.com', 'stackoverflow.com').replace('superuser.stackexchange.com', 'superuser.com'),
      title: stripHtml(it.title ?? ''),
      date: it.creation_date ? new Date(it.creation_date * 1000).toISOString().slice(0, 10) : null,
      text: truncate(stripHtml(`${it.title ?? ''}. ${it.body ?? it.excerpt ?? ''}`), LIM()),
      meta: { score: it.score, site, query },
    }))
    .filter((d) => d.text.length > 60);
}

// ---------- Optional: Reddit (free app-only OAuth) ----------
let redditToken = null;
async function redditAuth() {
  if (redditToken && redditToken.exp > Date.now()) return redditToken.value;
  const basic = Buffer.from(`${config.reddit.id}:${config.reddit.secret}`).toString('base64');
  const res = await fetch('https://www.reddit.com/api/v1/access_token', {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': config.userAgent },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error('Reddit auth failed: ' + res.status);
  const j = await res.json();
  redditToken = { value: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
  return redditToken.value;
}

export const redditEnabled = () => Boolean(config.reddit.id && config.reddit.secret);

export async function reddit(query, n = 8) {
  if (!redditEnabled()) return [];
  const token = await redditAuth();
  const data = await fetchJSON(
    `https://oauth.reddit.com/search?q=${encodeURIComponent(query)}&limit=${n}&sort=relevance&type=link&raw_json=1`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  return (data?.data?.children ?? [])
    .map(({ data: p }) => ({
      id: 'rd-' + p.id,
      type: 'reddit',
      url: 'https://www.reddit.com' + p.permalink,
      title: `r/${p.subreddit}: ${p.title}`,
      date: p.created_utc ? new Date(p.created_utc * 1000).toISOString().slice(0, 10) : null,
      text: truncate(`${p.title}. ${p.selftext ?? ''}`, LIM()),
      meta: { score: p.score, subreddit: p.subreddit, query },
    }))
    .filter((d) => d.text.length > 60);
}

// ---------- Optional: Tavily web search (free tier) ----------
export const webEnabled = () => Boolean(config.tavilyKey);

export async function webSearch(query, n = 6) {
  if (!webEnabled()) return [];
  const data = await fetchJSON('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { api_key: config.tavilyKey, query, max_results: n, search_depth: 'basic' },
    noCache: true,
  });
  return (data?.results ?? []).map((r) => ({
    id: 'web-' + hash(r.url),
    type: 'web',
    url: r.url,
    title: r.title,
    date: r.published_date?.slice(0, 10) ?? null,
    text: truncate(r.content ?? '', LIM()),
    meta: { query },
  }));
}
