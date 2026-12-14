import test from 'node:test';
import assert from 'node:assert/strict';
import { groupShows } from '../src/anime.js';

function season(id, english, prequel) {
  return {
    id, title: { english }, format: 'TV', startDate: { year: 2000 + id },
    coverImage: { large: 'cover-' + id, extraLarge: 'full-' + id },
    relations: { edges: prequel ? [{ relationType: 'PREQUEL', node: { id: prequel, format: 'TV' } }] : [] },
  };
}

test('related titles share a row with distinct covers in release order', () => {
  const first = season(1, 'Clannad');
  const shows = groupShows([season(2, 'After Story', 1), first, first, season(3, 'Other')]);
  assert.deepEqual(shows.map(s => s.title), ['Clannad', 'Other']);
  assert.deepEqual(shows[0].seasons.map(s => s.coverLarge), ['full-1', 'full-2']);
});

test('split parts share a case and a missing season leaves a gap in the badges', () => {
  const [show] = groupShows([season(1, 'Show'), season(3, 'Show Season 3'), season(4, 'Show Season 3 Part 2')]);
  assert.deepEqual(show.seasons.map(s => s.number), [1, 3]);
});

test('movies and specials do not become seasons', () => {
  assert.deepEqual(groupShows([{ format: 'MOVIE' }, { format: 'SPECIAL' }, null]), []);
});

test('DVD ratings combine split parts once and ignore missing scores', () => {
  const first = { ...season(1, 'Show'), userRating: 0, communityRating: 8.1 };
  const second = { ...season(2, 'Show Part 2'), userRating: 9, communityRating: 8.2 };
  const [show] = groupShows([first, first, second, season(3, 'Show Season 2')]);
  assert.deepEqual(show.seasons.map(s => [s.userRating, s.communityRating]), [[9, 8.15], [null, null]]);
});
