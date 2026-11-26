import { describe, expect, it } from 'vitest';
import { describeSchemaCheck } from './schema-version.js';

describe('describeSchemaCheck', () => {
  it('says nothing when the schema is up to date', () => {
    expect(describeSchemaCheck({ status: 'up_to_date', applied: ['0001_a.sql'] })).toBeUndefined();
  });

  it('names the pending migrations and the command that applies them', () => {
    const message = describeSchemaCheck({ status: 'pending', pending: ['0006_filing.sql', '0007_x.sql'] });
    expect(message).toContain('0006_filing.sql, 0007_x.sql');
    expect(message).toContain('pnpm db:migrate');
  });

  it('names unknown migrations and mismatched files', () => {
    expect(describeSchemaCheck({ status: 'unknown_in_database', unknown: ['0009_new.sql'] })).toMatch(/older than the database.*0009_new\.sql/);
    expect(describeSchemaCheck({ status: 'checksum_mismatch', mismatched: ['0001_a.sql'] })).toMatch(/checksum mismatch.*0001_a\.sql/);
  });
});
