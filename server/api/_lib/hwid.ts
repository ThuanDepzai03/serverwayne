import { createHmac } from 'node:crypto';

export function normalizeHwid(value: string): string {
  return value.trim().normalize('NFKC');
}

export function hashHwid(value: string, secret: string): string {
  return createHmac('sha256', secret).update(normalizeHwid(value), 'utf8').digest('hex');
}

export function hashLegacyHwid(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value.trim(), 'utf8').digest('hex');
}

export function isValidHwid(value: string): boolean {
  const normalized = normalizeHwid(value);
  return normalized.length >= 8 && normalized.length <= 256;
}

export function maskLicenseKey(value: string): string {
  return `****${value.slice(-4)}`;
}
