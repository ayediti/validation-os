// Apple App Store public APIs (iTunes Search + customer-review RSS): free, keyless,
// and per-country - which is exactly what we need to see what exists in which market.
import { fetchJSON } from '../http.js';
import { normalize, truncate } from '../util.js';

export const COUNTRY_NAMES = {
  us: 'United States', gb: 'United Kingdom', fr: 'France', de: 'Germany', es: 'Spain', it: 'Italy', nl: 'Netherlands',
  in: 'India', br: 'Brazil', id: 'Indonesia', ng: 'Nigeria', ke: 'Kenya', za: 'South Africa', eg: 'Egypt',
  jp: 'Japan', kr: 'South Korea', cn: 'China', sg: 'Singapore', ph: 'Philippines', vn: 'Vietnam', th: 'Thailand',
  mx: 'Mexico', ar: 'Argentina', co: 'Colombia', cl: 'Chile', ca: 'Canada', au: 'Australia', ae: 'United Arab Emirates',
  sa: 'Saudi Arabia', tr: 'Turkey', pl: 'Poland', se: 'Sweden', ch: 'Switzerland', be: 'Belgium', pt: 'Portugal', ma: 'Morocco',
};

function mapApp(r, country) {
  return {
    appId: r.trackId,
    name: r.trackName,
    seller: r.sellerName,
    country,
    ratings: r.userRatingCount ?? 0,
    rating: r.averageUserRating ? Math.round(r.averageUserRating * 10) / 10 : null,
    firstRelease: r.releaseDate?.slice(0, 10) ?? null,
    lastUpdate: r.currentVersionReleaseDate?.slice(0, 10) ?? null,
    genre: r.primaryGenreName,
    price: r.formattedPrice ?? (r.price ? String(r.price) : 'Free'),
    url: r.trackViewUrl?.split('?')[0],
    description: truncate((r.description ?? '').replace(/\s+/g, ' '), 400),
  };
}

export async function searchApps(term, country, limit = 8) {
  const data = await fetchJSON(
    `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=software&country=${country}&limit=${limit}`,
  );
  return (data?.results ?? []).map((r) => mapApp(r, country));
}

/** Look for a named company's app in a market. */
export async function findAppByName(name, country = 'us') {
  const apps = await searchApps(name, country, 6);
  const target = normalize(name);
  return apps.find((a) => normalize(a.name).includes(target) || normalize(a.seller).includes(target)) ?? null;
}
