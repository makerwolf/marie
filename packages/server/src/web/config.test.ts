import { describe, expect, it } from 'vitest';
import { readBankFetchSetting, readServeConfig } from './config.js';

const SECRET = Buffer.from('a-test-secret-of-some-length').toString('base64');
const base = { MARIE_BANK_FETCH: 'yaxi', MARIE_YAXI_KEY_ID: 'key-1', MARIE_YAXI_SECRET: SECRET };

describe('readBankFetchSetting', () => {
  it('is off when unset, empty or off', () => {
    expect(readBankFetchSetting({})).toEqual({ state: 'off' });
    expect(readBankFetchSetting({ MARIE_BANK_FETCH: '' })).toEqual({ state: 'off' });
    expect(readBankFetchSetting({ MARIE_BANK_FETCH: ' OFF ', MARIE_YAXI_KEY_ID: 'k' })).toEqual({ state: 'off' });
  });

  it('reads yaxi with the production environment by default', () => {
    expect(readBankFetchSetting(base)).toEqual({ state: 'yaxi', keyId: 'key-1', secret: SECRET, environment: 'production' });
    expect(readBankFetchSetting({ ...base, MARIE_BANK_FETCH: 'YAXI', MARIE_YAXI_ENVIRONMENT: '' })).toMatchObject({ state: 'yaxi', environment: 'production' });
  });

  it('reads the integration environment', () => {
    expect(readBankFetchSetting({ ...base, MARIE_YAXI_ENVIRONMENT: 'Integration' })).toMatchObject({ state: 'yaxi', environment: 'integration' });
  });

  it('is invalid for an unknown provider, a missing key id or secret, a bad secret or a bad environment', () => {
    for (const env of [
      { ...base, MARIE_BANK_FETCH: 'fints' },
      { ...base, MARIE_YAXI_KEY_ID: ' ' },
      { ...base, MARIE_YAXI_SECRET: undefined },
      { ...base, MARIE_YAXI_SECRET: 'not base64 !!' },
      { ...base, MARIE_YAXI_ENVIRONMENT: 'sandbox' },
    ]) {
      expect(readBankFetchSetting(env)).toMatchObject({ state: 'invalid' });
    }
  });

  it('never puts the secret into a reason', () => {
    const wrong = 'secret value with spaces!!';
    const setting = readBankFetchSetting({ ...base, MARIE_YAXI_SECRET: wrong });
    expect(setting.state).toBe('invalid');
    expect(JSON.stringify(setting)).not.toContain(wrong);
    const other = readBankFetchSetting({ ...base, MARIE_YAXI_ENVIRONMENT: SECRET });
    expect(JSON.stringify(other)).not.toContain(SECRET);
  });
});

describe('readServeConfig', () => {
  it('carries the bank fetch setting, off by default', () => {
    const env = { MARIE_DATABASE_URL: 'postgres://app@localhost/marie' };
    expect(readServeConfig(env, '/repo').bankFetch).toEqual({ state: 'off' });
    expect(readServeConfig({ ...env, ...base }, '/repo').bankFetch).toMatchObject({ state: 'yaxi', keyId: 'key-1' });
  });
});
