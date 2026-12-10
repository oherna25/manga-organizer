const JIKAN_BASE = 'https://api.jikan.moe/v4/manga';
const MAX_RETRIES = 2;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function cleanSearchTitle(title) {
  return String(title ?? '')
    .trim()
    .replace(/\(\s*manga\s*\)/gi, '')
    .replace(/\s+manga$/i, '')
    .replace(/^(.*?)\s*,\s*the$/i, 'The $1')
    .replace(/\s+/g, ' ')
    .trim();
}

function retryDelay(headers, attempt) {
  const after = Number(headers?.get?.('retry-after'));
  if (Number.isFinite(after) && after > 0) return after * 1000;
  return 1000 * (attempt + 1);
}

export async function fetchMalRating({
  title,
  malId = null,
  fetchImpl = fetch,
  sleepImpl = defaultSleep,
  timeoutMs = 5000,
}) {
  const byId = Number.isInteger(malId) && malId > 0;
  const query = byId ? null : cleanSearchTitle(title);
  if (!byId && !query) return null;
  const url = byId ? `${JIKAN_BASE}/${malId}` : `${JIKAN_BASE}?q=${encodeURIComponent(query)}&limit=1`;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let res;
    const controller = timeoutMs > 0 ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      res = await fetchImpl(url, {
        headers: { Accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (res.status === 429) {
      if (attempt < MAX_RETRIES) {
        await sleepImpl(retryDelay(res.headers, attempt));
        continue;
      }
      return null;
    }
    if (res.status === 404 || !res.ok) return null;
    const body = await res.json().catch(() => null);
    const item = byId ? body?.data : body?.data?.[0];
    if (!item) return null;
    const resolvedId = Number.isInteger(item.mal_id) ? item.mal_id : byId ? malId : null;
    if (!resolvedId) return null;
    const score = typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : null;
    return { malId: resolvedId, score };
  }
  return null;
}
