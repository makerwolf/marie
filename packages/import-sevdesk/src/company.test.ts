/**
 * The company data of the old system as a proposal: every rule of the mapping, with invented values (marker `Zzyzx`), and the fetch of the
 * one record over the fake of the old system.
 */
import { describe, expect, it } from 'vitest';
import { companyProposal } from './company.js';
import { fetchCompanyRecord } from './company-fetch.js';
import { FetchExportError } from './fetch-export.js';
import { SYNTHETIC_SEV_CLIENT, fakeSevdeskFetch } from './testing.js';

const answer = (record: unknown): unknown => ({ total: '1', objects: [record] });
const codes = (result: ReturnType<typeof companyProposal>): Record<string, string> => Object.fromEntries(result.notTaken.map((entry) => [entry.field, entry.code]));
const TOKEN = 'tok-Zzyzx-company-DISTINCT-VALUE';

describe('companyProposal', () => {
  it('maps the fields of the record and trims them', () => {
    const result = companyProposal(answer({ ...SYNTHETIC_SEV_CLIENT, name: '  Zzyzx Beispiel Werkstatt  ' }));
    expect(result.proposal).toEqual({
      legalName: 'Zzyzx Beispiel Werkstatt',
      addressLine1: 'Zzyzxgasse 12/3',
      postalCode: '9999',
      city: 'Zzyzxdorf',
      vatId: 'ATU00000000',
      taxNumber: '00 000/0000',
      email: 'office@zzyzx.example',
      phone: '+43 000 0000000',
      web: 'https://zzyzx.example',
      iban: 'AT000000000000000000',
      bic: 'ZZYZXATXX',
      companyRegisterNumber: 'FN 000000 z',
      defaultPaymentDays: 14,
      invoiceFooterText: 'Zzyzx Fusszeile: Danke für Ihren Auftrag.',
    });
  });

  it('never takes the country, the small-business flag, the account holder, the second address line or the logo, and says so by code only', () => {
    const result = companyProposal(answer({ ...SYNTHETIC_SEV_CLIENT, addressLine2: 'Zzyzx Stiege 4' }));
    expect(Object.keys(result.proposal)).not.toContain('country');
    expect(JSON.stringify(result.proposal)).not.toMatch(/Kontoinhaber|Stiege|logo/u);
    expect(codes(result)).toEqual({ country: 'country_reference_unresolved', smallSettlement: 'tax_treatment_not_taken', bankAccountHolder: 'not_taken_by_rule', addressLine2: 'not_taken_by_rule' });
    // no value in the list of what is not taken
    expect(JSON.stringify(result.notTaken)).not.toContain('Zzyzx');
    // the country is listed even when the record has none, because a person has to set it
    expect(codes(companyProposal(answer({ name: 'Zzyzx' })))['country']).toBe('country_reference_unresolved');
  });

  it('treats empty text and null as not in the old record', () => {
    const result = companyProposal(answer({ name: 'Zzyzx', addressStreet: '   ', addressZip: null, vatNumber: '' }));
    expect(result.proposal).toEqual({ legalName: 'Zzyzx' });
    expect(codes(result)).toMatchObject({ addressLine1: 'not_in_old_record', postalCode: 'not_in_old_record', vatId: 'not_in_old_record', city: 'not_in_old_record', iban: 'not_in_old_record', defaultPaymentDays: 'not_in_old_record', invoiceFooterText: 'not_in_old_record' });
  });

  it('does not take a value that is longer than the field of the profile allows, or of the wrong shape', () => {
    const result = companyProposal(answer({ name: 'Z'.repeat(201), addressStreet: 'Z'.repeat(200), addressZip: 'Z'.repeat(21), addressCity: 12, contactEmail: { id: '1', objectName: 'X' }, contactPhone: 'Z\u0000Z', bankIban: 'AT12', bankBic: 'Z'.repeat(12) }));
    expect(result.proposal).toEqual({ addressLine1: 'Z'.repeat(200) });
    expect(codes(result)).toMatchObject({ legalName: 'value_too_long', postalCode: 'value_too_long', city: 'wrong_shape', email: 'wrong_shape', phone: 'wrong_shape', iban: 'wrong_shape', bic: 'value_too_long' });
  });

  it('removes the spaces of the IBAN and takes nothing else of it', () => {
    expect(companyProposal(answer({ bankIban: ' AT00 0000 0000 0000 0000 ' })).proposal.iban).toBe('AT000000000000000000');
    expect(companyProposal(answer({ bankIban: 'A'.repeat(35) })).proposal.iban).toBeUndefined();
  });

  it('takes the days to pay only as a whole number from 0 to 365', () => {
    const days = (value: unknown): number | undefined => companyProposal(answer({ invoiceTimeToPay: value })).proposal.defaultPaymentDays;
    expect([days('0'), days('14'), days(' 30 '), days('365'), days(7)]).toEqual([0, 14, 30, 365, 7]);
    for (const bad of ['366', '-1', '1.5', '14 Tage', 'abc', 1.5, true, {}]) expect(days(bad)).toBeUndefined();
    expect(codes(companyProposal(answer({ invoiceTimeToPay: '14 Tage' })))['defaultPaymentDays']).toBe('not_a_number');
  });

  it('takes the footer only as plain text that fits', () => {
    const footer = (value: unknown) => companyProposal(answer({ printPdfFooter: value }));
    expect(footer('Zeile eins\nZeile zwei Zzyzx').proposal.invoiceFooterText).toBe('Zeile eins\nZeile zwei Zzyzx');
    expect(codes(footer('<p>Zzyzx</p>'))['invoiceFooterText']).toBe('not_plain_text');
    expect(codes(footer('a &amp; b'))['invoiceFooterText']).toBe('not_plain_text');
    expect(codes(footer('1 < 2'))['invoiceFooterText']).toBe('not_plain_text');
    expect(codes(footer('Z'.repeat(501)))['invoiceFooterText']).toBe('value_too_long');
    expect(footer('Z'.repeat(500)).proposal.invoiceFooterText).toHaveLength(500);
  });

  it('answers an empty proposal with one code for a record of another shape, and never throws', () => {
    const one = (value: unknown) => companyProposal(value);
    expect(one({ total: '0', objects: [] })).toEqual({ proposal: {}, notTaken: [{ field: 'record', code: 'record_missing' }] });
    expect(one({ total: '2', objects: [{ name: 'Zzyzx' }, { name: 'Garply' }] })).toEqual({ proposal: {}, notTaken: [{ field: 'record', code: 'record_ambiguous' }] });
    for (const value of [undefined, null, 'text', 7, [], {}, { objects: 'x' }, { objects: [null] }, { objects: [[1]] }]) {
      const result = one(value);
      expect(result.proposal).toEqual({});
      expect(result.notTaken).toHaveLength(1);
      expect(result.notTaken[0]?.field).toBe('record');
    }
    // a single object in place of a list is the record
    expect(one({ objects: { name: 'Zzyzx' } }).proposal).toEqual({ legalName: 'Zzyzx' });
  });
});

describe('fetchCompanyRecord', () => {
  it('asks once, with GET and the token in the header only, and gives the answer back', async () => {
    const fake = fakeSevdeskFetch({ token: TOKEN });
    const result = await fetchCompanyRecord({ token: TOKEN, fetch: fake.fetch });
    expect(companyProposal(result).proposal.legalName).toBe('Zzyzx Beispiel Werkstatt');
    expect(fake.requests).toHaveLength(1);
    const [request] = fake.requests;
    expect(new URL(request?.url ?? '').origin + new URL(request?.url ?? '').pathname).toBe('https://my.sevdesk.de/api/v1/SevClient');
    expect(request).toMatchObject({ method: 'GET', redirect: 'error', authorized: true, hasBody: false });
    expect(request?.url).not.toContain('DISTINCT');
  });

  it('turns every failure into a code without the token', async () => {
    const code = async (options: Parameters<typeof fakeSevdeskFetch>[0], extra: Partial<Parameters<typeof fetchCompanyRecord>[0]> = {}): Promise<string> => {
      const fake = fakeSevdeskFetch(options);
      const failure = await fetchCompanyRecord({ token: TOKEN, fetch: fake.fetch, ...extra }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(FetchExportError);
      expect(String((failure as Error).message)).not.toContain('DISTINCT');
      return (failure as FetchExportError).code;
    };
    expect(await code({ token: 'another-token-entirely' })).toBe('import_fetch_unauthorized');
    expect(await code({ token: TOKEN, override: () => new Response('{}', { status: 429 }) })).toBe('import_fetch_rate_limited');
    expect(await code({ token: TOKEN, sevClient: null })).toBe('import_fetch_unexpected_response');
    expect(await code({ token: TOKEN, override: () => new Response('<html>Zzyzx</html>', { status: 200 }) })).toBe('import_fetch_unexpected_response');
    expect(await code({ token: TOKEN, override: () => { throw new Error(`socket closed for ${TOKEN}`); } })).toBe('import_fetch_network');
    // a request that does not answer in time
    const hanging = ((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof fetch;
    expect(await code({ token: TOKEN }, { timeoutMs: 20, fetch: hanging })).toBe('import_fetch_network');
    // cancelled by the caller
    const controller = new AbortController();
    controller.abort();
    expect(await code({ token: TOKEN }, { signal: controller.signal })).toBe('import_fetch_cancelled');
  });
});
