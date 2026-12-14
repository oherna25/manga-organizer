import test from 'node:test';
import assert from 'node:assert/strict';
import { ORDER_MODES, normalizeOrderMode, isOrderableLayout, sortSeries } from '../src/sort.js';

test('ORDER_MODES and normalizeOrderMode validate and fall back to alpha', () => {
  assert.deepEqual(ORDER_MODES, ['alpha', 'count', 'mal', 'userRating', 'communityRating']);
  assert.equal(normalizeOrderMode('alpha'), 'alpha');
  assert.equal(normalizeOrderMode('count'), 'count');
  assert.equal(normalizeOrderMode('mal'), 'mal');
  assert.equal(normalizeOrderMode('unknown'), 'alpha');
  assert.equal(normalizeOrderMode(null), 'alpha');
  assert.equal(normalizeOrderMode(undefined), 'alpha');
});

test('isOrderableLayout is true only for standard and free', () => {
  assert.equal(isOrderableLayout('standard'), true);
  assert.equal(isOrderableLayout('free'), true);
  assert.equal(isOrderableLayout('efficient'), false);
  assert.equal(isOrderableLayout('dense'), false);
  assert.equal(isOrderableLayout('other'), false);
});

test('sortSeries sorts alphabetically without mutating input', () => {
  const input = [
    { id: '1', title: 'Vinland Saga', count: 14 },
    { id: '2', title: 'akira', count: 6 },
    { id: '3', title: 'Berserk', count: 42 },
  ];
  const snapshot = input.map((s) => ({ ...s }));
  const sorted = sortSeries(input, 'alpha');

  assert.deepEqual(
    sorted.map((s) => s.title),
    ['akira', 'Berserk', 'Vinland Saga'],
  );
  assert.deepEqual(input, snapshot);
  assert.notEqual(sorted, input);
});

test('sortSeries sorts by count descending with alphabetical tie-breaker', () => {
  const input = [
    { id: '1', title: 'Chainsaw Man', count: 18 },
    { id: '2', title: 'Berserk', count: 42 },
    { id: '3', title: 'Akira', count: 18 },
    { id: '4', title: 'Dandadan', count: 12 },
  ];
  const sorted = sortSeries(input, 'count');

  assert.deepEqual(
    sorted.map((s) => s.title),
    ['Berserk', 'Akira', 'Chainsaw Man', 'Dandadan'],
  );
});

test('sortSeries sorts by MAL rating descending, tie-breaks alphabetically, and places unrated last', () => {
  const input = [
    { id: '1', title: 'No Rating B', count: 5 },
    { id: '2', title: 'Vagabond', count: 37 },
    { id: '3', title: 'Monster', count: 9 },
    { id: '4', title: 'Berserk', count: 42 },
    { id: '5', title: 'No Rating A', count: 3 },
    { id: '6', title: 'Bad Score', count: 2 },
  ];
  const scores = new Map([
    ['Berserk', 9.47],
    ['Vagabond', 9.15],
    ['Monster', 9.15],
    ['No Rating A', null],
    ['No Rating B', undefined],
    ['Bad Score', Number.NaN],
  ]);
  const snapshot = input.map((s) => ({ ...s }));
  const sorted = sortSeries(input, 'mal', (s) => scores.get(s.title));

  assert.deepEqual(
    sorted.map((s) => s.title),
    ['Berserk', 'Monster', 'Vagabond', 'Bad Score', 'No Rating A', 'No Rating B'],
  );
  assert.deepEqual(input, snapshot);
});

test('DVD sorts average rated seasons, leave unrated shows last and keep seasons in order', () => {
  const shows = [
    { title: 'A', seasons: [{ userRating: null, communityRating: 8 }] },
    { title: 'B', seasons: [{ userRating: 8, communityRating: 7 }] },
    { title: 'C', seasons: [{ userRating: 10 }, { userRating: 4 }, { userRating: null }] },
    { title: 'D', seasons: [{ userRating: 9, communityRating: 7 }, {}] },
  ];
  const titles = mode => sortSeries(shows, mode).map(show => show.title);
  assert.deepEqual(titles('userRating'), ['D', 'B', 'C', 'A']);
  assert.deepEqual(titles('communityRating'), ['A', 'B', 'D', 'C']);
  assert.deepEqual(shows[2].seasons.map(s => s.userRating), [10, 4, null]);
});
