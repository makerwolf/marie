import { describe, expect, it } from 'vitest';
import { readBankFetchSetting, readServeConfig } from './config.js';

const SECRET = Buffer.from('a-test-secret-of-some-length').toString('base64');
const old = { MARIE_BANK_FETCH: 'yaxi', MARIE_YAXI_KEY_ID: 'key-1', MARIE_YAXI_SECRET: SECRET };

describe('readBankFetchSetting', () => {
  it('uses the production environment by default', () => {
    expect(readBankFetchSetting({})).toEqual({ state: 'ready', environment: 'production', ignoredVariables: [] });
    expect(readBankFetchSetting({ MARIE_YAXI_ENVIRONMENT: '' })).toMatchObject({ state: 'ready', environment: 'production' });
  });

  it('reads the integration environment', () => {
    expect(readBankFetchSetting({ MARIE_YAXI_ENVIRONMENT: 'Integration' })).toMatchObject({ state: 'ready', environment: 'integration' });
  });

  it('is invalid for an unknown environment, without naming its value', () => {
    const setting = readBankFetchSetting({ MARIE_YAXI_ENVIRONMENT: SECRET });
    expect(setting).toMatchObject({ state: 'invalid' });
    expect(JSON.stringify(setting)).not.toContain(SECRET);
  });

  it('names the variables of the first version that are still set and ignores them, never their values', () => {
    const setting = readBankFetchSetting(old);
    expect(setting).toEqual({ state: 'ready', environment: 'production', ignoredVariables: ['MARIE_BANK_FETCH', 'MARIE_YAXI_KEY_ID', 'MARIE_YAXI_SECRET'] });
    expect(JSON.stringify(setting)).not.toContain(SECRET);
    expect(readBankFetchSetting({ MARIE_BANK_FETCH: ' ', MARIE_YAXI_KEY_ID: '' }).ignoredVariables).toEqual([]);
  });
});

describe('readServeConfig', () => {
  it('carries the bank fetch setting', () => {
    const env = { MARIE_DATABASE_URL: 'postgres://app@localhost/marie' };
    expect(readServeConfig(env, '/repo').bankFetch).toEqual({ state: 'ready', environment: 'production', ignoredVariables: [] });
    expect(readServeConfig({ ...env, ...old }, '/repo').bankFetch).toMatchObject({ state: 'ready', ignoredVariables: ['MARIE_BANK_FETCH', 'MARIE_YAXI_KEY_ID', 'MARIE_YAXI_SECRET'] });
  });

  it('reads the limit of an uploaded backup archive in MB, 20 GB by default', () => {
    const env = { MARIE_DATABASE_URL: 'postgres://app@localhost/marie' };
    expect(readServeConfig(env, '/repo').backupUploadMaxBytes).toBe(20 * 1024 * 1024 * 1024);
    expect(readServeConfig({ ...env, MARIE_BACKUP_UPLOAD_MAX_MB: '500' }, '/repo').backupUploadMaxBytes).toBe(500 * 1024 * 1024);
    expect(readServeConfig({ ...env, MARIE_BACKUP_UPLOAD_MAX_MB: '' }, '/repo').backupUploadMaxBytes).toBe(20 * 1024 * 1024 * 1024);
    expect(() => readServeConfig({ ...env, MARIE_BACKUP_UPLOAD_MAX_MB: 'lots' }, '/repo')).toThrow(/MARIE_BACKUP_UPLOAD_MAX_MB/u);
  });
});
