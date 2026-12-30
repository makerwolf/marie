import { INVOICE_LABEL_KEYS, OutsideKnowledgeError } from '@marie/country-api';
import { describe, expect, it } from 'vitest';
import { EU_MEMBER_STATES, austria } from './index.js';

describe('country module AT: invoicing', () => {
  const standard = { sellerScheme: 'AT:standard', on: '2026-05-10' };
  const seller = { name: 'S', address: { line1: 'a', postCode: '1', city: 'c', countryCode: 'AT' }, vatId: 'ATU12345678' };
  const buyer = { name: 'B', address: { line1: 'a', postCode: '1', city: 'c', countryCode: 'AT' }, isBusiness: true };
  const line = { description: 'x', quantityMilli: 1000, taxCodeKey: 'AT:vat.standard', rateBp: 2000, category: 'taxable' as const, net: 1000_00, tax: 200_00 };
  const facts = (extra: Record<string, unknown> = {}) => ({
    type: 'invoice' as const,
    currency: 'EUR',
    issueDate: '2026-05-10',
    serviceFrom: '2026-05-02',
    serviceTo: '2026-05-02',
    seller,
    buyer,
    lines: [line],
    netTotal: 1000_00,
    taxTotal: 200_00,
    grossTotal: 1200_00,
    ...extra,
  });

  it('asks for name and address always, the VAT id and the register number only where the business has them', () => {
    expect(austria.invoiceRules.requiredSellerStatements({ vatId: null, taxNumber: '12 345/6789', companyRegisterNumber: null })).toEqual(['name', 'address']);
    expect(austria.invoiceRules.requiredSellerStatements({ vatId: 'ATU12345678', taxNumber: null, companyRegisterNumber: null })).toEqual(['name', 'address', 'vatId']);
    expect(austria.invoiceRules.requiredSellerStatements({ vatId: ' ', taxNumber: null, companyRegisterNumber: 'FN 123456 a' })).toEqual(['name', 'address', 'companyRegister']);
  });

  it('warns when an estimate to a consumer nowhere says that it is not binding', () => {
    const keys = (texts: string[], buyerIsBusiness = false) => austria.invoiceRules.validateEstimate({ buyerIsBusiness, texts }).map((issue) => `${issue.severity} ${issue.path} ${issue.messageKey}`);
    const warned = ['warning footerText AT:estimate.consumer_without_non_binding'];
    expect(keys([])).toEqual(warned);
    expect(keys([], true)).toEqual([]);
    for (const said of ['Dieser Kostenvoranschlag ist unverbindlich.', 'UNVERBINDLICHER Kostenvoranschlag', 'Die Preise sind nicht verbindlich.', 'Angaben ohne Gewähr.', 'This estimate is non-binding.', 'This estimate is not binding.']) expect(keys(['Danke!', said]), said).toEqual([]);
    for (const other of ['Verbindliches Angebot', 'Dieses Angebot ist nicht unverbindlich.', 'Verkauf ohne Gewährleistung', 'Angebot freibleibend']) expect(keys([other]), other).toEqual(warned);
    expect(austria.invoiceRules.validateEstimate({ buyerIsBusiness: false, texts: [] })[0]?.source).toMatchObject({ reviewedByTaxAdvisor: false, checkedOn: '2026-12-30' });
  });

  it('has the words of the printed invoice in German and English, for every key', () => {
    for (const locale of ['de-AT', 'en']) {
      const table = austria.invoiceTexts.labels(locale);
      for (const key of INVOICE_LABEL_KEYS) expect(table[key], `${locale} ${key}`).toBeTruthy();
    }
    expect(austria.invoiceTexts.labels('fr')['title.invoice']).toBe('Rechnung');
  });

  it('cites a provision opened at RIS for every issue and note, none reviewed by a tax advisor', () => {
    const broken = facts({ seller: { ...seller, vatId: undefined, address: { ...seller.address, city: '' } }, serviceFrom: undefined, issueDate: undefined, lines: [] });
    const issues = austria.invoiceRules.validate(broken, standard);
    expect(issues.length).toBeGreaterThan(3);
    for (const issue of issues) {
      expect(issue.source.url, issue.messageKey).toContain('ris.bka.gv.at');
      expect(issue.source.checkedOn).toBe('2026-11-26');
      expect(issue.source.reviewedByTaxAdvisor).toBe(false);
      expect(Boolean(issue.message['de-AT'] && issue.message['en'])).toBe(true);
    }
    const eu = facts({ buyer: { ...buyer, vatId: 'FR12345678901' }, lines: [{ ...line, taxCodeKey: 'AT:vat.out_of_scope.eu_b2b_service', category: 'outside_scope' as const, rateBp: 0, tax: 0 }] });
    const notes = austria.invoiceRules.requiredNotes(eu, standard);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ key: 'AT:invoice_note.recipient_liable', wordingNeedsReview: true });
    expect(notes[0]?.source.reviewedByTaxAdvisor).toBe(false);
  });

  it('knows the 27 member states, and the resolver says why it suggests nothing', () => {
    expect(EU_MEMBER_STATES).toHaveLength(27);
    expect(new Set(EU_MEMBER_STATES).size).toBe(27);
    const none = austria.tax.resolve({ sellerScheme: 'AT:standard', supplyDate: '2026-05-02', buyerCountry: 'CH', buyerIsBusiness: true, buyerHasVatId: true, kind: 'service' });
    expect(none.suggestions).toEqual([]);
    expect(none.noSuggestionReason?.['en']).toContain('No verified rule');
    expect(none.noSuggestionReason?.['de-AT']).toContain('Keine verifizierte Regel');
  });

  it('offers the other domestic rates as alternatives behind 20 %, the 4.9 % rate only from its date', () => {
    const before = austria.tax.resolve({ sellerScheme: 'AT:standard', supplyDate: '2026-06-30', buyerCountry: 'AT', buyerIsBusiness: true, buyerHasVatId: true, kind: 'service' });
    expect(before.suggestions.map((s) => s.taxCodeKey)).toEqual(['AT:vat.standard', 'AT:vat.reduced_13', 'AT:vat.reduced_10', 'AT:vat.special_19']);
    expect(before.suggestions.filter((s) => s.isDefault)).toHaveLength(1);
    const after = austria.tax.resolve({ sellerScheme: 'AT:standard', supplyDate: '2026-07-01', buyerCountry: 'AT', buyerIsBusiness: false, buyerHasVatId: false, kind: 'goods' });
    expect(after.suggestions.map((s) => s.taxCodeKey)).toContain('AT:vat.reduced_4_9');
  });

  it('sets an EN 16931 category only where it is settled, and the two technically validated ones', () => {
    const codes = new Map(austria.tax.codes('2026-12-01').map((code) => [code.key, code.en16931Category]));
    expect(codes.get('AT:vat.standard')).toBe('S');
    expect(codes.get('AT:vat.exempt.small_business')).toBe('E');
    expect(codes.get('AT:vat.out_of_scope.eu_b2b_service')).toBe('AE');
    expect(codes.get('AT:vat.reverse_charge.foreign_service')).toBeUndefined();
    expect(codes.get('AT:vat.intra_community_acquisition')).toBeUndefined();
    expect(codes.get('AT:vat.input.non_deductible')).toBeUndefined();
  });

  describe('exempt supplies of § 6 Abs 1 UStG (ADR-0046)', () => {
    const exempt = new Map(austria.tax.codes('2026-12-01').filter((code) => code.key.startsWith('AT:vat.exempt.') && code.key !== 'AT:vat.exempt.small_business' && code.key !== 'AT:vat.exempt.intra_community_supply').map((code) => [code.key, code]));
    const invoiceable = ['AT:vat.exempt.real_estate_supply', 'AT:vat.exempt.no_deduction_counted', 'AT:vat.exempt.no_deduction_not_counted'];

    it('has six codes: the three without input tax deduction are for invoices (E, with the note), the three export-like ones are not', () => {
      expect([...exempt.keys()].sort()).toEqual([...invoiceable, 'AT:vat.exempt.export', 'AT:vat.exempt.export_processing', 'AT:vat.exempt.international'].sort());
      for (const key of invoiceable) {
        expect(exempt.get(key)).toMatchObject({ category: 'exempt', rate: 0, direction: 'output', en16931Category: 'E', invoiceNoteKey: 'AT:invoice_note.exemption' });
        expect(exempt.get(key)?.forInvoices).not.toBe(false);
      }
      for (const key of ['AT:vat.exempt.export', 'AT:vat.exempt.export_processing', 'AT:vat.exempt.international']) {
        expect(exempt.get(key)).toMatchObject({ forInvoices: false });
        expect(exempt.get(key)?.en16931Category).toBeUndefined();
      }
      expect([...exempt.values()].filter((code) => code.noInputDeduction === true).map((code) => code.key).sort()).toEqual([...invoiceable].sort());
      expect(Object.fromEntries([...exempt].map(([key, code]) => [key, code.countsForSmallBusinessLimit]))).toEqual({
        'AT:vat.exempt.export': true,
        'AT:vat.exempt.export_processing': true,
        'AT:vat.exempt.international': true,
        'AT:vat.exempt.real_estate_supply': true,
        'AT:vat.exempt.no_deduction_counted': true,
        'AT:vat.exempt.no_deduction_not_counted': false,
      });
    });

    it('reports the base in 000 and in the line of the exemption', () => {
      const lines = Object.fromEntries([...exempt].map(([key, code]) => [key, (code.reportLines ?? []).map((l) => l.lineKey)]));
      expect(lines).toEqual({
        'AT:vat.exempt.export': ['000', '011'],
        'AT:vat.exempt.export_processing': ['000', '012'],
        'AT:vat.exempt.international': ['000', '015'],
        'AT:vat.exempt.real_estate_supply': ['000', '019'],
        'AT:vat.exempt.no_deduction_counted': ['000', '020'],
        'AT:vat.exempt.no_deduction_not_counted': ['000', '020'],
      });
    });

    it('adds the exemption note for the invoiceable codes only, and never suggests one by itself', () => {
      for (const key of invoiceable) {
        const line = { ...facts().lines[0]!, taxCodeKey: key, rateBp: 0, category: 'exempt' as const, tax: 0 };
        const document = facts({ lines: [line] });
        const notes = austria.invoiceRules.requiredNotes(document, { sellerScheme: 'AT:standard', on: '2026-05-10' });
        expect(notes.map((note) => note.key)).toEqual(['AT:invoice_note.exemption']);
        expect(notes[0]?.texts['de-AT']).toBe('Für diese Leistung gilt eine Steuerbefreiung nach § 6 Abs. 1 UStG.');
      }
      expect(austria.invoiceRules.requiredNotes(facts(), { sellerScheme: 'AT:standard', on: '2026-05-10' }).map((note) => note.key)).not.toContain('AT:invoice_note.exemption');
      for (const country of ['AT', 'DE', 'US']) {
        for (const scheme of ['AT:standard', 'AT:small_business'] as const) {
          const keys = austria.tax.resolve({ sellerScheme: scheme, supplyDate: '2026-05-02', buyerCountry: country, buyerIsBusiness: true, buyerHasVatId: true, kind: 'service' }).suggestions.map((s) => s.taxCodeKey);
          expect(keys.filter((key) => exempt.has(key))).toEqual([]);
        }
      }
    });
  });

  describe('intra-Community supply of goods (ADR-0051 slice 5)', () => {
    const code = austria.tax.codes('2026-12-01').find((candidate) => candidate.key === 'AT:vat.exempt.intra_community_supply');
    const euSeller = { ...seller };
    const euBuyer = { name: 'Client SARL', address: { line1: '1 Rue Exemple', postCode: '75001', city: 'Paris', countryCode: 'FR' }, vatId: 'FR12345678901', isBusiness: true };
    const goodsLine = { description: 'Fotodrucke', quantityMilli: 1000, taxCodeKey: 'AT:vat.exempt.intra_community_supply', rateBp: 0, category: 'exempt' as const, net: 100_00, tax: 0 };
    const goods = (extra: Record<string, unknown> = {}) => facts({ buyer: euBuyer, lines: [goodsLine], netTotal: 100_00, taxTotal: 0, grossTotal: 100_00, ...extra });

    it('needs the recipient\'s country and a date or period of supply, which the e-invoice carries (BR-IC-11, BR-IC-12)', () => {
      const keys = (document: ReturnType<typeof goods>) => austria.invoiceRules.validate(document, standard).map((issue) => issue.messageKey);
      expect(keys(goods())).not.toContain('AT:invoice.buyer_country_missing_intra_community');
      expect(keys(goods({ buyer: { ...euBuyer, address: { ...euBuyer.address, countryCode: '' } } }))).toContain('AT:invoice.buyer_country_missing_intra_community');
      expect(keys(goods({ serviceFrom: undefined, serviceTo: undefined }))).toContain('AT:invoice.service_date_missing');
    });

    it('is an exempt output code with category K, line 000 and 017, the note and the kind goods', () => {
      expect(code).toMatchObject({ direction: 'output', category: 'exempt', rate: 0, en16931Category: 'K', invoiceNoteKey: 'AT:invoice_note.intra_community_supply', recapitulativeKind: 'goods', countsForSmallBusinessLimit: true });
      expect(code?.forInvoices).not.toBe(false);
      expect(code?.reportLines?.map((l) => `${l.side}:${l.lineKey}:${l.amount}`)).toEqual(['output:000:base', 'output:017:base']);
      expect(code?.source.url).toContain('10004929');
      expect(code?.source.reviewedByTaxAdvisor).toBe(false);
    });

    it('marks the EU service as a service and no other code as reported', () => {
      const kinds = Object.fromEntries(austria.tax.codes('2026-12-01').filter((c) => c.recapitulativeKind !== undefined).map((c) => [c.key, c.recapitulativeKind]));
      expect(kinds).toEqual({ 'AT:vat.out_of_scope.eu_b2b_service': 'service', 'AT:vat.exempt.intra_community_supply': 'goods' });
    });

    it('prints the note in both languages, is never simplified and needs both VAT IDs', () => {
      expect(austria.invoiceRules.validate(goods(), standard)).toEqual([]);
      const notes = austria.invoiceRules.requiredNotes(goods(), standard);
      expect(notes.map((note) => note.key)).toEqual(['AT:invoice_note.intra_community_supply']);
      expect(notes[0]?.texts['de-AT']).toContain('Art. 6 Abs. 1 iVm Art. 7');
      expect(notes[0]?.texts['en']).toContain('Art. 6 (1)');
      expect(notes[0]?.wordingNeedsReview).toBe(true);
      expect(austria.invoiceRules.simplified(goods({ grossTotal: 50_00 }), standard)).toBe(false);
      const paths = (document: ReturnType<typeof goods>) => austria.invoiceRules.validate(document, standard).map((issue) => `${issue.severity} ${issue.path}`);
      expect(paths(goods({ buyer: { ...euBuyer, vatId: undefined } }))).toEqual(['error buyer.vatId']);
      expect(paths(goods({ seller: { ...euSeller, vatId: undefined } }))).toEqual(['error seller.vatId']);
      expect(paths(goods({ buyer: { ...euBuyer, address: { ...euBuyer.address, countryCode: 'AT' } } }))).toEqual(['error buyer.address']);
      expect(paths(goods({ lines: [{ ...goodsLine, tax: 20_00 }] }))).toEqual(['error lines[0].tax']);
      expect(paths(goods({ issueDate: '2026-06-20' }))).toEqual(['warning issueDate']);
    });

    it('is suggested for goods to an EU business with a VAT ID, standard scheme only', () => {
      const resolve = (extra: Record<string, unknown>) => austria.tax.resolve({ sellerScheme: 'AT:standard', supplyDate: '2026-05-02', buyerCountry: 'FR', buyerIsBusiness: true, buyerHasVatId: true, kind: 'goods', ...extra } as never);
      expect(resolve({}).suggestions.map((s) => [s.taxCodeKey, s.isDefault, s.noteKeys])).toEqual([['AT:vat.exempt.intra_community_supply', true, ['AT:invoice_note.intra_community_supply']]]);
      expect(resolve({ buyerHasVatId: false }).suggestions).toEqual([]);
      expect(resolve({ buyerIsBusiness: false, buyerHasVatId: false }).suggestions).toEqual([]);
      expect(resolve({ kind: 'service' }).suggestions.map((s) => s.taxCodeKey)).toEqual(['AT:vat.out_of_scope.eu_b2b_service']);
      expect(resolve({ sellerScheme: 'AT:small_business' }).suggestions).toEqual([]);
    });
  });

  it('refuses to answer outside the years it knows', () => {
    expect(() => austria.invoiceRules.validate(facts(), { sellerScheme: 'AT:standard', on: '2028-02-01' })).toThrow(OutsideKnowledgeError);
    expect(() => austria.tax.resolve({ sellerScheme: 'AT:standard', supplyDate: '2025-12-31', buyerCountry: 'AT', buyerIsBusiness: true, buyerHasVatId: true, kind: 'service' })).toThrow(OutsideKnowledgeError);
  });

  it('checks identifiers by format only, and says the format is not verified against an official source', () => {
    expect(austria.identifiers.validate('vat_id', 'atu 12345678', 'AT')).toMatchObject({ valid: true, level: 'format', normalized: 'ATU12345678', formatVerified: false });
    expect(austria.identifiers.validate('vat_id', 'ATU1234567X', 'AT').valid).toBe(false);
    expect(austria.identifiers.validate('tax_number', '91 123/4567', 'AT')).toMatchObject({ valid: true, formatVerified: false });
  });

  it('limits numbers to a length and characters, and allows several series', () => {
    const rules = austria.invoiceRules.numbering();
    expect(rules).toMatchObject({ consecutiveWithinSeries: true, multipleSeriesAllowed: true });
    expect(rules.allowedCharacters.test('2026-0001')).toBe(true);
    expect(rules.allowedCharacters.test('2026 0001')).toBe(false);
    expect(rules.source.citation).toContain('§ 11 Abs 1 Z 3 lit h UStG');
  });

  it('prints a replacement note, in both languages, only when the invoice replaces a version that left', () => {
    expect(austria.invoiceRules.requiredNotes(facts(), standard)).toEqual([]);
    const notes = austria.invoiceRules.requiredNotes(facts({ replaces: { issueDate: '2026-05-10' } }), standard);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ key: 'AT:invoice_note.replaces_earlier_version', wordingNeedsReview: true });
    expect(notes[0]?.texts).toEqual({ 'de-AT': 'Berichtigte Rechnung. Ersetzt die Fassung vom 10.05.2026.', en: 'Corrected invoice. Replaces the version of 10 May 2026.' });
    expect(notes[0]?.source.reviewedByTaxAdvisor).toBe(false);
  });
  describe('advance and final invoices (ADR-0023)', () => {
    const cash = { ...standard, vatBasis: 'cash' as const };

    it('are supported for taxation by received payments only; for the other way the module refuses, with a reason in both languages', () => {
      expect(austria.invoiceRules.advanceFinalSupport(cash)).toEqual({ supported: true });
      for (const context of [{ ...standard, vatBasis: 'accrual' as const }, standard]) {
        const support = austria.invoiceRules.advanceFinalSupport(context);
        expect(support.supported).toBe(false);
        if (!support.supported) expect(Object.keys(support.reason).sort()).toEqual(['de-AT', 'en']);
      }
      expect(() => austria.invoiceRules.advanceFinalSupport({ ...cash, on: '2028-02-01' })).toThrow(OutsideKnowledgeError);
    });

    it('an advance invoice must say what it is expected to supply, or that nothing is agreed; no late-invoice warning for the supply', () => {
      const missing = austria.invoiceRules.validate(facts({ kind: 'advance' }), cash);
      expect(missing.find((issue) => issue.messageKey === 'AT:invoice.advance_supply_missing')).toMatchObject({ severity: 'error', path: 'expectedSupply' });
      for (const expectedSupply of ['dated', 'none_agreed'] as const) {
        expect(austria.invoiceRules.validate(facts({ kind: 'advance', expectedSupply }), cash).map((issue) => issue.messageKey)).not.toContain('AT:invoice.advance_supply_missing');
      }
      const noSupplyAgreed = facts({ kind: 'advance', expectedSupply: 'none_agreed', serviceFrom: undefined, serviceTo: undefined });
      expect(austria.invoiceRules.validate(noSupplyAgreed, cash).map((issue) => issue.messageKey)).not.toContain('AT:invoice.service_date_missing');
      const partialPeriod = facts({ kind: 'advance', expectedSupply: 'none_agreed', serviceFrom: '2026-05-02', serviceTo: undefined });
      expect(austria.invoiceRules.validate(partialPeriod, cash).map((issue) => issue.messageKey)).toContain('AT:invoice.service_date_missing');
      const late = facts({ kind: 'advance', expectedSupply: 'dated', serviceFrom: '2025-09-01', serviceTo: '2025-09-02' });
      expect(austria.invoiceRules.validate(late, cash).map((issue) => issue.messageKey)).not.toContain('AT:invoice.late_invoice');
      expect(austria.invoiceRules.validate({ ...late, kind: 'regular' }, cash).map((issue) => issue.messageKey)).toContain('AT:invoice.late_invoice');
    });

    // Legal source (RIS UStG 1994, Gesetzesnummer 10004873, read 2026-12-03; not reviewed by a tax advisor):
    // § 11 Abs 1a UStG binds recipient VAT ID and reverse-charge note to EU supplies ("im übrigen Gemeinschaftsgebiet"),
    // whereas third-country B2B services fall under § 3a Abs 6 UStG outside the EU.
    it('third-country services outside scope are not treated as EU reverse charge', () => {
      const usBuyer = { name: 'US Corp', address: { line1: '1 Main St', postCode: '10001', city: 'New York', countryCode: 'US' }, isBusiness: true };
      const thirdCountry = facts({
        buyer: usBuyer,
        lines: [{ ...line, taxCodeKey: 'AT:vat.out_of_scope.third_country_service', category: 'outside_scope' as const, rateBp: 0, tax: 0 }],
        netTotal: 300_00,
        taxTotal: 0,
        grossTotal: 300_00,
      });
      const issues = austria.invoiceRules.validate(thirdCountry, standard).map((issue) => issue.messageKey);
      expect(issues).not.toContain('AT:invoice.buyer_vat_id_missing_reverse_charge');
      expect(austria.invoiceRules.requiredNotes(thirdCountry, standard)).toEqual([]);
      expect(austria.invoiceRules.simplified(thirdCountry, standard)).toBe(true);
    });

    // Legal source (RIS UStG 1994, Gesetzesnummer 10004873, read 2026-12-03; not reviewed by a tax advisor):
    // § 6 Abs 1 Z 27 (Umsätze nach § 1 Abs 1 Z 1 und 2), § 3a Abs 6 (B2B service place of supply at recipient's seat),
    // and § 11 Abs 1a UStG (intra-Community reverse charge applies to small businesses too).
    it('small-business tax resolution suggests exemption when buyer country is missing, euB2bService in EU B2B with VAT ID, and declines third-country B2B services', () => {
      const missingCountry = austria.tax.resolve({ sellerScheme: 'AT:small_business', supplyDate: '2026-05-02', buyerCountry: undefined, buyerIsBusiness: true, buyerHasVatId: false, kind: 'service' });
      expect(missingCountry.suggestions[0]).toMatchObject({ taxCodeKey: 'AT:vat.exempt.small_business', noteKeys: ['AT:invoice_note.small_business'] });
      expect(austria.tax.resolve({ sellerScheme: 'AT:standard', supplyDate: '2026-05-02', buyerCountry: undefined, buyerIsBusiness: true, buyerHasVatId: false, kind: 'service' }).suggestions).toEqual([]);
      expect(austria.tax.resolve({ sellerScheme: 'AT:small_business', supplyDate: '2026-05-02', buyerCountry: 'DE', buyerIsBusiness: true, buyerHasVatId: true, kind: 'service' }).suggestions[0]).toMatchObject({
        taxCodeKey: 'AT:vat.out_of_scope.eu_b2b_service',
        noteKeys: ['AT:invoice_note.recipient_liable'],
      });
      expect(austria.tax.resolve({ sellerScheme: 'AT:small_business', supplyDate: '2026-05-02', buyerCountry: 'DE', buyerIsBusiness: true, buyerHasVatId: false, kind: 'service' }).suggestions).toEqual([]);
      expect(austria.tax.resolve({ sellerScheme: 'AT:small_business', supplyDate: '2026-05-02', buyerCountry: 'US', buyerIsBusiness: true, buyerHasVatId: false, kind: 'service' }).suggestions).toEqual([]);
      expect(austria.tax.resolve({ sellerScheme: 'AT:small_business', supplyDate: '2026-05-02', buyerCountry: 'AT', buyerIsBusiness: true, buyerHasVatId: true, kind: 'service' }).suggestions[0]?.taxCodeKey).toBe('AT:vat.exempt.small_business');
    });

    it('a final invoice warns once for every advance invoice on which nothing was received', () => {
      const issues = austria.invoiceRules.validate(
        facts({ kind: 'final', advances: [{ number: '2026-0001', issueDate: '2026-04-01', receivedGross: 0 }, { number: '2026-0002', issueDate: '2026-04-02', receivedGross: 600_00 }] }),
        cash,
      );
      expect(issues.filter((issue) => issue.messageKey === 'AT:invoice.advance_not_paid')).toEqual([expect.objectContaining({ severity: 'warning', path: 'advance:2026-0001' })]);
      expect(austria.invoiceRules.validate(facts({ kind: 'final', advances: [{ number: '2026-0002', issueDate: '2026-04-02', receivedGross: 600_00 }] }), cash).some((issue) => issue.messageKey === 'AT:invoice.advance_not_paid')).toBe(false);
    });

    it('prints the titles of the two kinds in German and English', () => {
      expect(austria.invoiceTexts.labels('de-AT')['title.advance']).toBe('Anzahlungsrechnung');
      expect(austria.invoiceTexts.labels('de-AT')['title.final']).toBe('Schlussrechnung');
      expect(austria.invoiceTexts.labels('en')['title.advance']).toBe('Advance invoice');
      expect(austria.invoiceTexts.labels('en')['title.final']).toBe('Final invoice');
    });
  });
});
