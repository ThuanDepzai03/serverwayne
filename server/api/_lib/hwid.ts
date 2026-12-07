import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

export function normalizeHwid(value: string): string {
  return value.trim().normalize('NFKC');
}

function hwidEncryptionKey(secret: string): Buffer {
  return createHmac('sha256', secret).update('wayne:hwid-value-encryption:v1').digest();
}

export function encryptHwid(value: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', hwidEncryptionKey(secret), iv);
  const encrypted = Buffer.concat([cipher.update(normalizeHwid(value), 'utf8'), cipher.final()]);
  return [
    'v1',
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.');
}

export function decryptHwid(value: string, secret: string): string {
  const [version, encodedIv, encodedTag, encodedData, extra] = value.split('.');
  if (version !== 'v1' || !encodedIv || !encodedTag || !encodedData || extra !== undefined) {
    throw new Error('Invalid encrypted HWID format');
  }
  const iv = Buffer.from(encodedIv, 'base64url');
  const tag = Buffer.from(encodedTag, 'base64url');
  const encrypted = Buffer.from(encodedData, 'base64url');
  if (iv.length !== 12 || tag.length !== 16 || encrypted.length < 1 || encrypted.length > 1024) {
    throw new Error('Invalid encrypted HWID payload');
  }
  const decipher = createDecipheriv('aes-256-gcm', hwidEncryptionKey(secret), iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  const normalized = normalizeHwid(decrypted);
  if (!isValidHwid(normalized)) throw new Error('Invalid decrypted HWID');
  return normalized;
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
