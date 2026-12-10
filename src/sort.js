export const ORDER_MODES = ['alpha', 'count', 'mal'];

export function normalizeOrderMode(value) {
  return ORDER_MODES.includes(value) ? value : 'alpha';
}

export function isOrderableLayout(layoutMode) {
  return layoutMode === 'standard' || layoutMode === 'free';
}

const compareTitle = (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });

export function sortSeries(list, mode, getMalScore = () => null) {
  const order = normalizeOrderMode(mode);
  if (order === 'mal') {
    const decorated = list.map((item) => {
      const raw = getMalScore(item);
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
