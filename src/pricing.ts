export function calculateUsdEquivalentCents(priceVnd: number): number {
  if (!Number.isSafeInteger(priceVnd) || priceVnd <= 0) {
    throw new RangeError('VND price must be a positive safe integer');
  }
  return Math.floor((priceVnd * 23 + 249999) / 250000) * 50;
}
