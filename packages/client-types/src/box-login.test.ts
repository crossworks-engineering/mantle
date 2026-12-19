import { describe, expect, it } from 'vitest';
import { BOX_LOGIN_DOMAIN, boxLoginEmail, isBoxLogin } from './box-login';

describe('box login address', () => {
  const id = '3F0A1B2C-0000-4000-8000-000000000001';

  it('makes an address under the reserved domain, from the login id', () => {
    expect(boxLoginEmail(id)).toBe(`box-${id.toLowerCase()}@${BOX_LOGIN_DOMAIN}`);
    expect(BOX_LOGIN_DOMAIN.endsWith('.invalid')).toBe(true);
  });

  it('marks only an address under that domain', () => {
    expect(isBoxLogin(boxLoginEmail(id))).toBe(true);
    expect(isBoxLogin('BOX-X@BOX.INVALID')).toBe(true);
    expect(isBoxLogin('jo@example.com')).toBe(false);
    expect(isBoxLogin('jo@notbox.invalid')).toBe(false);
    expect(isBoxLogin('box.invalid@example.com')).toBe(false);
    expect(isBoxLogin(null)).toBe(false);
    expect(isBoxLogin(undefined)).toBe(false);
  });
});
