import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSearchTitle, fetchMalRating } from '../src/mal-ratings.js';

function jsonResponse(body, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    async json() {
      return body;
    },
  };
}

test('cleanSearchTitle strips manga tags, rewrites trailing The, and collapses spaces', () => {
  assert.equal(cleanSearchTitle('Apothecary Diaries , The'), 'The Apothecary Diaries');
  assert.equal(cleanSearchTitle('Chainsaw Man (manga)'), 'Chainsaw Man');
  assert.equal(cleanSearchTitle('  Bocchi the Rock  manga  '), 'Bocchi the Rock');
  assert.equal(cleanSearchTitle('Frieren (Manga)'), 'Frieren');
  assert.equal(cleanSearchTitle(''), '');
});

test('fetchMalRating fetches by malId when provided', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return jsonResponse({ data: { mal_id: 2, score: 9.47 } });
  };

  const result = await fetchMalRating({ title: 'Berserk', malId: 2, fetchImpl });
  assert.deepEqual(calls, ['https://api.jikan.moe/v4/manga/2']);
  assert.deepEqual(result, { malId: 2, score: 9.47 });
});

test('fetchMalRating searches by cleaned title when malId is absent', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return jsonResponse({ data: [{ mal_id: 107562, score: 8.67 }] });
  };

  const result = await fetchMalRating({ title: 'Apothecary Diaries , The', fetchImpl });
  assert.deepEqual(calls, ['https://api.jikan.moe/v4/manga?q=The%20Apothecary%20Diaries&limit=1']);
  assert.deepEqual(result, { malId: 107562, score: 8.67 });
});

test('fetchMalRating returns null on 404 or empty search result', async () => {
  const notFound = await fetchMalRating({
    title: 'Missing',
    malId: 9999999,
    fetchImpl: async () => jsonResponse({}, 404),
  });
  assert.equal(notFound, null);

  const empty = await fetchMalRating({
    title: 'Unknown Series',
    fetchImpl: async () => jsonResponse({ data: [] }),
  });
  assert.equal(empty, null);
});

test('fetchMalRating retries up to 2 times on HTTP 429', async () => {
  let attempts = 0;
  const delays = [];
  const fetchImpl = async () => {
    attempts++;
    if (attempts < 3) return jsonResponse({}, 429, { 'retry-after': '1' });
    return jsonResponse({ data: { mal_id: 13, score: 9.22 } });
  };
  const sleepImpl = async (ms) => {
    delays.push(ms);
  };

  const result = await fetchMalRating({ title: 'One Piece', malId: 13, fetchImpl, sleepImpl });
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [1000, 1000]);
  assert.deepEqual(result, { malId: 13, score: 9.22 });

  let exhaustedAttempts = 0;
  const exhausted = await fetchMalRating({
    title: 'One Piece',
    malId: 13,
    fetchImpl: async () => {
      exhaustedAttempts++;
      return jsonResponse({}, 429);
    },
    sleepImpl: async () => {},
  });
  assert.equal(exhaustedAttempts, 3);
  assert.equal(exhausted, null);
});

test('fetchMalRating returns null on network error', async () => {
  const result = await fetchMalRating({
    title: 'Berserk',
    malId: 2,
    fetchImpl: async () => {
      throw new TypeError('network down');
    },
  });
  assert.equal(result, null);
});
