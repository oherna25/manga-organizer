export const ORDER_MODES = ['alpha', 'count', 'mal', 'userRating', 'communityRating'];

export function normalizeOrderMode(value) {
  return ORDER_MODES.includes(value) ? value : 'alpha';
}

export function isOrderableLayout(layoutMode) {
  return layoutMode === 'standard' || layoutMode === 'free';
}

const compareTitle = (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });

export function averageRating(items, field) {
  const scores = items.map(item => item[field]).filter(score => Number.isFinite(score) && score > 0);
  if (!scores.length) return null;
  const sum = scores.reduce((total, score) => total + Math.round(score * 100), 0);
  return Math.round(sum / scores.length) / 100;
}

export function sortSeries(list, mode, getMalScore = () => null) {
  const order = normalizeOrderMode(mode);
  if (['mal', 'userRating', 'communityRating'].includes(order)) {
    const decorated = list.map((item) => {
      const raw = order === 'mal' ? getMalScore(item) : averageRating(item.seasons, order);
      const score = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
      return { item, score };
    });
    decorated.sort((a, b) => {
      if (a.score === null && b.score === null) return compareTitle(a.item, b.item);
      if (a.score === null) return 1;
      if (b.score === null) return -1;
      return b.score - a.score || compareTitle(a.item, b.item);
    });
    return decorated.map((entry) => entry.item);
  }
  const copy = [...list];
  if (order === 'count') {
    return copy.sort((a, b) => b.count - a.count || compareTitle(a, b));
  }
  return copy.sort(compareTitle);
}
