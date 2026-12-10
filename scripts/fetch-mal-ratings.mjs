#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { cleanSearchTitle, fetchMalRating } from '../src/mal-ratings.js';

const root = new URL('..', import.meta.url);
const collection = JSON.parse(readFileSync(new URL('src/collection.json', root), 'utf8'));
const covers = JSON.parse(readFileSync(new URL('src/covers.json', root), 'utf8'));
const overrides = JSON.parse(readFileSync(new URL('scripts/cover-overrides.json', root), 'utf8'));

const key = (title) => title.trim().toLowerCase().replace(/\s+/g, ' ');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function anilist(query, variables) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after') || 30);
      await sleep(wait * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`AniList HTTP ${res.status}`);
    const body = await res.json();
    return body.data;
  }
  throw new Error('AniList rate limited');
}

async function fetchAnilistMalIds(ids) {
  const map = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    if (i) await sleep(1500);
    const batch = ids.slice(i, i + 50);
    const data = await anilist(
      'query($ids:[Int]){ Page(perPage:50){ media(id_in:$ids, type:MANGA){ id idMal } } }',
      { ids: batch },
    );
    for (const m of data?.Page?.media ?? []) {
      if (m.idMal) map.set(m.id, m.idMal);
    }
  }
  return map;
}

async function searchMalIdViaAnilist(title) {
  const data = await anilist(
    'query($s:String){ Page(perPage:1){ media(search:$s, type:MANGA, format_in:[MANGA,ONE_SHOT], sort:SEARCH_MATCH){ id idMal } } }',
    { s: title },
  );
  return data?.Page?.media?.[0]?.idMal ?? null;
}

async function fetchMalPageScore(malId) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`https://myanimelist.net/manga/${malId}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
    });
    if (res.status === 429 || res.status === 503) {
      await sleep(2000 * (attempt + 1));
      continue;
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`MAL HTTP ${res.status}`);
    const html = await res.text();
    const match = html.match(/class="score-label[^"]*">([0-9]+\.[0-9]+)</);
    return match ? Number(match[1]) : null;
  }
  return null;
}

const anilistIds = [...new Set(Object.values(covers).map((c) => c.id).filter(Boolean))];
const malIdByAnilist = await fetchAnilistMalIds(anilistIds);
console.log(`Resolved ${malIdByAnilist.size}/${anilistIds.length} AniList IDs to MAL IDs.`);

const ratings = {};
let scored = 0;
for (const { title } of collection) {
  const k = key(title);
  const cover = covers[k];
  let malId = cover?.id ? malIdByAnilist.get(cover.id) : null;
  if (!malId) {
    try {
      malId = await searchMalIdViaAnilist(overrides.search[k] ?? cleanSearchTitle(title));
    } catch {}
  }
  if (!malId) {
    console.log(`--  ${title}: no MAL ID`);
    continue;
  }
  try {
    const jikan = await fetchMalRating({ title, malId });
    const score = jikan?.score ?? (await fetchMalPageScore(malId));
    ratings[k] = { malId, score };
    if (score !== null) scored++;
    console.log(`${score !== null ? score.toFixed(2) : 'N/A '}  ${title} (mal:${malId})`);
  } catch (err) {
    console.warn(`Failed ${title} (mal:${malId}): ${err.message}`);
  }
  await sleep(300);
}

writeFileSync(new URL('src/mal-ratings.json', root), JSON.stringify(ratings, null, 2) + '\n');
console.log(`\nWrote ${Object.keys(ratings).length} entries (${scored} scored) to src/mal-ratings.json`);
