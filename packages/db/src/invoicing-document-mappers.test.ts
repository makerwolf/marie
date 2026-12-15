import { describe, expect, it } from 'vitest';
import { translateInvoicingDbError } from './invoicing-document-mappers.js';

const unique = (constraint: string): Error => Object.assign(new Error('duplicate key'), { code: '23505', constraint });

describe('translateInvoicingDbError', () => {
  it('maps a duplicate estimate number to number_conflict', () => {
    expect(translateInvoicingDbError(unique('document_estimate_number_unique'))).toMatchObject({ code: 'number_conflict' });
  });

  it('maps a second standard layout to layout_version_conflict', () => {
    expect(translateInvoicingDbError(unique('document_layout_one_standard'))).toMatchObject({ code: 'layout_version_conflict' });
  });
});
