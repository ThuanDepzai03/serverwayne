import { describe, expect, it } from 'vitest';
import { calculateUsdEquivalentCents } from '../src/pricing.js';

describe('VND price display conversion', () => {
  it.each([
    [5000, 50],
    [60000, 300],
    [120000, 600],
    [250000, 1150],
  ])('converts %i VND to %i USD cents', (priceVnd, expectedCents) => {
    expect(calculateUsdEquivalentCents(priceVnd)).toBe(expectedCents);
  });

  it('rejects invalid VND amounts', () => {
    expect(() => calculateUsdEquivalentCents(0)).toThrow(RangeError);
    expect(() => calculateUsdEquivalentCents(5.5)).toThrow(RangeError);
  });
});
