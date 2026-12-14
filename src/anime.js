import { averageRating } from './sort.js';
import { anilist, coverOfMedia } from './list-import.js';

const fields = `id idMal averageScore format title { english romaji } coverImage { large extraLarge color }
  startDate { year month day }
  relations { edges { relationType node { id format } } }`;
const formats = new Set(['TV', 'TV_SHORT', 'ONA']);

function release(media) {
  const { year, month, day } = media.startDate;
  return (year || 9999) * 10000 + (month || 0) * 100 + (day || 0);
}

export function groupShows(media) {
  const parents = new Map();
  function root(id) {
    while (parents.has(id)) id = parents.get(id);
    return id;
  }
  const titles = new Map();
  const entries = new Map();
  for (const item of media) {
    if (!item || !formats.has(item.format)) continue;
    entries.set(item.id, item);
    const title = (item.title.english || item.title.romaji).toLowerCase();
    const base = title.replace(/\s+(?:season \d+|\d+(?:st|nd|rd|th) season|part \d+|cour \d+).*$/, '');
    const links = item.relations.edges
      .filter(e => ['PREQUEL', 'SEQUEL'].includes(e.relationType) && formats.has(e.node?.format))
      .map(e => e.node.id);
    if (titles.has(base) && (base !== title || titles.get(base).split)) links.push(titles.get(base).id);
    titles.set(base, { id: item.id, split: base !== title });
    for (const id of links) {
      if (root(id) !== root(item.id)) parents.set(root(id), root(item.id));
    }
  }
  const groups = new Map();
  const parts = new Map();
  for (const item of [...entries.values()].sort((a, b) => release(a) - release(b) || a.id - b.id)) {
    const key = root(item.id);
    const cover = coverOfMedia(item);
    const title = cover.match.replace(/\s+(?:Part|Cour) \d+$/i, '');
    if (!groups.has(key)) groups.set(key, { id: 'anime-' + item.id, title, seasons: [] });
    const show = groups.get(key);
    const existing = show.seasons.find(s => s.match === title);
    if (existing) {
      parts.get(existing).push(item);
      continue;
    }
    const explicit = title.match(/\bseason (\d+)\b/i) ?? title.match(/\b(\d+)(?:st|nd|rd|th) season\b/i);
    const number = Number(explicit?.[1]) || (show.seasons.at(-1)?.number ?? 0) + 1;
    const season = { ...cover, match: title, number };
    show.seasons.push(season);
    parts.set(season, [item]);
  }
  for (const [season, items] of parts) {
    season.userRating = averageRating(items, 'userRating');
    season.communityRating = averageRating(items, 'communityRating');
  }
  return [...groups.values()];
}

async function aniListProfile(name) {
  const query = `query($name:String,$chunk:Int) {
    MediaListCollection(userName:$name,type:ANIME,chunk:$chunk,perChunk:100) {
      hasNextChunk lists { entries { status score(format:POINT_10_DECIMAL) media { ${fields} } } }
    }
  }`;
  const items = [];
  for (let chunk = 1; ; chunk++) {
    const { MediaListCollection: page } = await anilist(query, { name, chunk });
    for (const list of page.lists) {
      for (const { status, score, media } of list.entries) {
        if (status === 'PLANNING' || !media) continue;
        items.push({ ...media, userRating: score, communityRating: media.averageScore / 10 });
      }
    }
    if (!page.hasNextChunk) return items;
  }
}

async function malProfile(name) {
  const ratings = new Map();
  for (let offset = 0; ; ) {
    const response = await fetch('/api/mal?' + new URLSearchParams({ name, offset }));
    const rows = response.ok && await response.json().catch(() => null);
    if (!Array.isArray(rows)) throw new Error('Could not load MyAnimeList. Check the username and list privacy.');
    for (const row of rows) {
      if (row.status !== 6) ratings.set(row.anime_id, {
        userRating: Number(row.score),
        communityRating: Number(row.anime_score_val),
      });
    }
    if (rows.length < 300) break;
    offset += rows.length;
  }
  const query = `query($ids:[Int]) {
    Page(perPage:50) { media(type:ANIME,idMal_in:$ids) { ${fields} } }
  }`;
  const items = [];
  const all = [...ratings.keys()];
  for (let i = 0; i < all.length; i += 50) {
    if (i) await new Promise(resolve => setTimeout(resolve, 2000));
    const { Page } = await anilist(query, { ids: all.slice(i, i + 50) });
    for (const media of Page.media) items.push({ ...media, ...ratings.get(media.idMal) });
  }
  return items;
}

export async function fetchShows(source, name) {
  return groupShows(await (source === 'AniList' ? aniListProfile(name) : malProfile(name)));
}
