import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOK_SIZE_LIMITS,
  DEFAULT_BOOK_D,
  INCH,
  cleanBookSize,
  defaultBookInches,
  formatBookSize,
  resolveBookDims,
} from '../src/book-size.js';

test('defaultBookInches converts scene units to inches rounded to 2 decimals', () => {
  const inches = defaultBookInches({ height: 1.82, thickness: 0.17 });
  assert.deepEqual(inches, {
    height: Math.round((1.82 / INCH) * 100) / 100,
    width: Math.round((0.17 / INCH) * 100) / 100,
    length: Math.round((DEFAULT_BOOK_D / INCH) * 100) / 100,
  });
});

test('cleanBookSize handles null/non-object, clamping, rounding, and fallback values', () => {
  const fallback = { height: 7.5, width: 0.75, length: 5.0 };

  assert.equal(cleanBookSize(null, fallback), null);
  assert.equal(cleanBookSize(undefined, fallback), null);
  assert.equal(cleanBookSize('8x1x5', fallback), null);
  assert.equal(cleanBookSize(42, fallback), null);
  assert.equal(cleanBookSize([8, 1, 5], fallback), null);

  assert.deepEqual(
    cleanBookSize({ enabled: 1, height: 8.256, width: '0.884', length: 5.751 }, fallback),
    { enabled: true, height: 8.26, width: 0.88, length: 5.75 },
  );

  assert.deepEqual(
    cleanBookSize({ enabled: 0, height: -5, width: 99, length: 0.2 }, fallback),
    {
      enabled: false,
      height: BOOK_SIZE_LIMITS.height[0],
      width: BOOK_SIZE_LIMITS.width[1],
      length: BOOK_SIZE_LIMITS.length[0],
    },
  );

  assert.deepEqual(
    cleanBookSize({ enabled: true, height: 500, width: 0.01, length: 100 }, fallback),
    {
      enabled: true,
      height: BOOK_SIZE_LIMITS.height[1],
      width: BOOK_SIZE_LIMITS.width[0],
      length: BOOK_SIZE_LIMITS.length[1],
    },
  );

  assert.deepEqual(
    cleanBookSize({ enabled: true, height: NaN, width: '', length: null }, fallback),
    { enabled: true, height: 7.5, width: 0.75, length: 5.0 },
  );

  assert.deepEqual(
    cleanBookSize({ enabled: false, height: Infinity, width: 'bad' }, fallback),
    { enabled: false, height: 7.5, width: 0.75, length: 5.0 },
  );
});

test('resolveBookDims converts enabled inches to scene units and falls back when disabled', () => {
  const defaultLook = { thickness: 0.16, height: 1.77 };

  assert.deepEqual(resolveBookDims(null, defaultLook), {
    thickness: 0.16,
    height: 1.77,
    depth: DEFAULT_BOOK_D,
  });

  assert.deepEqual(
    resolveBookDims({ enabled: false, height: 10, width: 2, length: 7 }, defaultLook),
    {
      thickness: 0.16,
      height: 1.77,
      depth: DEFAULT_BOOK_D,
    },
  );

  const custom = resolveBookDims({ enabled: true, height: 10, width: 1.5, length: 7 }, defaultLook);
  assert.ok(Math.abs(custom.height - 10 * INCH) < 1e-9);
  assert.ok(Math.abs(custom.thickness - 1.5 * INCH) < 1e-9);
  assert.ok(Math.abs(custom.depth - 7 * INCH) < 1e-9);
});

test('formatBookSize formats height, width, and length in inches', () => {
  assert.equal(formatBookSize({ height: 8.25, width: 0.75, length: 5.75 }), '8.25 × 0.75 × 5.75 in');
});
