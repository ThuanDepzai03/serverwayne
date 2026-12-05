import { describe, expect, it } from 'vitest';
import { createDesktopActivationUrl } from '../src/lib/desktop.js';

describe('desktop activation URL', () => {
  it('uses the wayne activate protocol and URL-encodes the one-time code', () => {
    expect(createDesktopActivationUrl('code_with-safe-chars')).toBe(
      'wayne://activate?code=code_with-safe-chars',
    );
    expect(createDesktopActivationUrl('code+with/slash')).toBe(
      'wayne://activate?code=code%2Bwith%2Fslash',
    );
  });
});
