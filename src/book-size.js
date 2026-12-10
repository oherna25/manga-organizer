export const INCH = 0.254;
export const DEFAULT_BOOK_D = 1.15;

export const BOOK_SIZE_LIMITS = {
  height: [1, 24],
  width: [0.1, 6],
  length: [1, 20],
};

const round2 = (value) => Math.round(value * 100) / 100;

function readDim(raw, key, fallback) {
  const value = raw[key];
  const parsed = value === '' || value === null || value === undefined ? NaN : Number(value);
  const base = Number.isFinite(parsed) ? parsed : Number(fallback);
  const [min, max] = BOOK_SIZE_LIMITS[key];
  const clamped = Math.min(max, Math.max(min, Number.isFinite(base) ? base : min));
  return round2(clamped);
}

export function defaultBookInches(defaultLook) {
  return {
    height: round2(defaultLook.height / INCH),
    width: round2(defaultLook.thickness / INCH),
    length: round2(DEFAULT_BOOK_D / INCH),
  };
}

export function cleanBookSize(raw, fallbackInches) {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return {
    enabled: Boolean(raw.enabled),
    height: readDim(raw, 'height', fallbackInches.height),
    width: readDim(raw, 'width', fallbackInches.width),
    length: readDim(raw, 'length', fallbackInches.length),
  };
}

export function resolveBookDims(bookSize, defaultLook) {
  if (bookSize?.enabled) {
    return {
      thickness: bookSize.width * INCH,
      height: bookSize.height * INCH,
      depth: bookSize.length * INCH,
    };
  }
  return {
    thickness: defaultLook.thickness,
    height: defaultLook.height,
    depth: DEFAULT_BOOK_D,
  };
}

export function formatBookSize(bookSize) {
  return `${bookSize.height} × ${bookSize.width} × ${bookSize.length} in`;
}
