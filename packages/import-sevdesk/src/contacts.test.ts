/**
 * The plan for the contacts of the export (ADR-0022, section 3, "Contacts"): each rule on an export of its own, the fields, the
 * flags, what is skipped, that the plan does not depend on years or invoices, and that nothing of a contact reaches the report.
 * A toy check of a VAT number stands in for the country: this package knows none.
 */
import { describe, expect, it } from 'vitest';
import { toyContactChecks } from './contact-testing.js';
import { UNNAMED_KIND } from './contacts.js';
import { buildPlan, type ImportPlan, type PlanOptions } from './plan.js';
import { buildReport, formatReport } from './report.js';
import { REASONS } from './reasons.js';
import { ExportBuilder, FIXTURE_SECRETS, fileChecksOf, syntheticExport, toExportData, type SyntheticExport } from './testing.js';

const OPTIONS: PlanOptions = { cutover: '2026-11-30', closedThroughYear: 2025, today: '2026-11-29', contactChecks: toyContactChecks };

const planOf = (exported: SyntheticExport, options: Partial<PlanOptions> = {}): ImportPlan => buildPlan(toExportData(exported), fileChecksOf(exported), { ...OPTIONS, ...options });
/** An export with contacts only (the rest of the export is empty). */
const single = (build: (b: ExportBuilder) => void, options: Partial<PlanOptions> = {}): ImportPlan => {
  const b = new ExportBuilder();
  build(b);
  return planOf(b.build(), options);
};
const count = (plan: ImportPlan, reason: string, kind = 'contact'): number => plan.problems.filter((problem) => problem.reason === reason && problem.kind === kind).reduce((sum, problem) => sum + problem.count, 0);
const contactCodes = (plan: ImportPlan): string[] => plan.problems.filter((problem) => problem.kind === 'contact').map((problem) => `${problem.reason}:${problem.count}`);
const byId = (plan: ImportPlan, id: string) => plan.contacts.find((contact) => contact.sourceId === id);

describe('the fields', () => {
  it('an organisation with its address, e-mail, phone number, customer number, VAT number and payment term', () => {
    const plan = single((b) => b.contact({ id: 1, name: 'Thud Handels GmbH', customerNumber: 'KD-9001', vatNumber: 'atu 5566 7788', street: 'Blorp Gasse 3', zip: '4020', city: 'Linz', email: 'office@thud-handels.example', phone: '+43 732 55 55 55', timeToPay: 14 }));
    expect(plan.contacts).toHaveLength(1);
    expect(byId(plan, '1')).toMatchObject({
      sourceId: '1',
      kind: 'company',
      name: 'Thud Handels GmbH',
      customerNumber: 'KD-9001',
      // normalised by the check of the country
      vatId: 'ATU55667788',
      email: 'office@thud-handels.example',
      phone: '+43 732 55 55 55',
      addressLine1: 'Blorp Gasse 3',
      addressLine2: null,
      postalCode: '4020',
      city: 'Linz',
      defaultPaymentDays: 14,
    });
    expect(byId(plan, '1')?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a person: the first and the family name', () => {
    const plan = single((b) => b.contact({ id: 2, person: true, surename: 'Wibble', familyname: 'Zork', vatNumber: '' }));
    expect(byId(plan, '2')).toMatchObject({ kind: 'person', name: 'Wibble Zork', vatId: null });
  });

  it('a street of several lines: the first is the first address line, the rest the second', () => {
    const plan = single((b) => b.contact({ id: 3, street: 'Blorp Gasse 3\n  Stiege 2 \n\nTür 7' }));
    expect(byId(plan, '3')).toMatchObject({ addressLine1: 'Blorp Gasse 3', addressLine2: 'Stiege 2, Tür 7' });
  });

  it('the main e-mail address before the first one; a phone number before a mobile number; none where the export has none', () => {
    const plan = single((b) => {
      b.contact({ id: 4, email: 'first@example.test' });
      // a main address that comes later in the export wins
      b.resources.communicationWays.push({ id: '1', contact: { id: '4' }, type: 'EMAIL', value: 'plain@example.test', main: '0' });
      b.resources.communicationWays.push({ id: '90', contact: { id: '4' }, type: 'MOBILE', value: '0660 1', main: '1' });
      b.contact({ id: 5 });
    });
    expect(byId(plan, '4')?.email).toBe('first@example.test');
    expect(byId(plan, '4')?.phone).toBe('0660 1');
    expect(byId(plan, '5')).toMatchObject({ email: null, phone: null });
  });

  it('a contact without an address row has no address; the address rows of other contacts are not mixed in', () => {
    const plan = single((b) => {
      b.contact({ id: 6, noAddress: true });
      b.contact({ id: 7, street: 'Blorp Gasse 3' });
    });
    expect(byId(plan, '6')).toMatchObject({ addressLine1: null, postalCode: null, city: null, countrySourceId: null });
    expect(byId(plan, '7')?.addressLine1).toBe('Blorp Gasse 3');
  });

  it('texts longer than MARIE stores are cut and said so; a payment term outside 0 to 365 days is dropped', () => {
    const plan = single((b) => b.contact({ id: 8, name: 'N'.repeat(260), timeToPay: 400 }));
    expect([...(byId(plan, '8')?.name ?? '')]).toHaveLength(200);
    expect(byId(plan, '8')?.defaultPaymentDays).toBeNull();
    expect(count(plan, 'field_truncated')).toBe(1);
  });

  it('fields MARIE has no place for are not carried: the plan holds the fields of its contact model and the customer number', () => {
    const plan = single((b) => b.contact({ id: 9 }));
    expect(Object.keys(byId(plan, '9') as object).sort()).toEqual(
      ['addressLine1', 'addressLine2', 'becomesPerson', 'buyerReference', 'city', 'countrySourceId', 'customerNumber', 'defaultPaymentDays', 'eInvoiceAddress', 'email', 'entries', 'fingerprint', 'kind', 'name', 'organisationSourceId', 'orphanedPerson', 'phone', 'postalCode', 'sourceId', 'vatId', 'waysLeftOut'],
    );
  });
});

describe('the contacts that are not planned', () => {
  it('a contact without a usable name', () => {
    const plan = single((b) => {
      b.contact({ id: 1, name: null });
      b.contact({ id: 2, name: '   ' });
      b.contact({ id: 3, person: true, surename: '', familyname: ' ' });
      b.contact({ id: 4, name: 'Thud Handels GmbH' });
    });
    expect(plan.contacts.map((contact) => contact.sourceId)).toEqual(['4']);
    expect(count(plan, 'contact_name_missing')).toBe(3);
    expect(REASONS.contact_name_missing.disposition).toBe('skipped');
  });

  it('a row without an id; two different rows with the same id (all of them); identical rows are merged', () => {
    const plan = single((b) => {
      b.resources.contacts.push({ name: 'Thud Handels GmbH' }, 'not a row', null);
      b.contact({ id: 10, name: 'Blorp A' });
      b.resources.contacts.push({ id: '10', objectName: 'Contact', name: 'Blorp B' });
      b.contact({ id: 11, name: 'Blorp C' });
      b.resources.contacts.push(structuredClone(b.resources.contacts.at(-1)));
    });
    expect(plan.contacts.map((contact) => contact.sourceId)).toEqual(['11']);
    expect(count(plan, 'row_unreadable')).toBe(3);
    expect(count(plan, 'row_conflicting_duplicate')).toBe(2);
    expect(count(plan, 'row_duplicate_merged')).toBe(1);
  });
});

describe('the contacts that are planned and flagged', () => {
  it('a person that belongs to an organisation and that no document names becomes its contact person', () => {
    const plan = single((b) => {
      b.contact({ id: 1, name: 'Thud Handels GmbH' });
      b.contact({ id: 2, person: true, parent: 1 });
      b.contact({ id: 3, person: true });
    });
    expect(plan.contacts.map((contact) => contact.sourceId)).toEqual(['1', '2', '3']);
    expect(byId(plan, '2')).toMatchObject({ organisationSourceId: '1', becomesPerson: true });
    expect(byId(plan, '3')).toMatchObject({ organisationSourceId: null, becomesPerson: false });
    expect(count(plan, 'contact_person_entry')).toBe(1);
    // nothing of the organisation is copied into the person
    expect(JSON.stringify(byId(plan, '2'))).not.toContain('Thud');
  });

  it('an address whose country cannot be resolved: no country is guessed, the reference is carried', () => {
    const plan = single((b) => {
      b.contact({ id: 1 });
      b.contact({ id: 2, noAddress: true });
    });
    expect(byId(plan, '1')).toMatchObject({ countrySourceId: '1' });
    expect(byId(plan, '1')).not.toHaveProperty('country');
    expect(count(plan, 'contact_country_unresolved')).toBe(1);
  });

  it('a VAT number that the check refuses: the contact comes in without it', () => {
    const plan = single((b) => {
      b.contact({ id: 1, vatNumber: 'ATU1234' });
      b.contact({ id: 2, vatNumber: 'ATU55667788' });
      b.contact({ id: 3, vatNumber: `AT${'9'.repeat(40)}` });
    });
    expect(byId(plan, '1')?.vatId).toBeNull();
    expect(byId(plan, '2')?.vatId).toBe('ATU55667788');
    expect(byId(plan, '3')?.vatId).toBeNull();
    expect(count(plan, 'contact_vat_id_refused')).toBe(2);
  });

  it('what the check says about a number does not change the fingerprint of the source row; without a check the number is taken as it is', () => {
    const exported = (() => {
      const b = new ExportBuilder();
      b.contact({ id: 1, vatNumber: 'ATU1234' });
      return b.build();
    })();
    const checked = planOf(exported);
    const unchecked = buildPlan(toExportData(exported), fileChecksOf(exported), { cutover: '2026-11-30', closedThroughYear: 2025, today: '2026-11-29' });
    expect(byId(checked, '1')?.vatId).toBeNull();
    expect(byId(unchecked, '1')?.vatId).toBe('ATU1234');
    expect(byId(checked, '1')?.fingerprint).toBe(byId(unchecked, '1')?.fingerprint);
  });

  it('twins by VAT number or by exact name: both are planned, nothing is merged, each one says so', () => {
    const plan = single((b) => {
      b.contact({ id: 1, name: 'Quark Zwilling OG', vatNumber: 'ATU66778899' });
      b.contact({ id: 2, name: 'Quark Zwilling OG', vatNumber: 'ATU66778899' });
      // the same VAT number, written another way, under another name
      b.contact({ id: 3, name: 'Quark Dritter GmbH', vatNumber: 'atu 6677 8899' });
      // the same name, another VAT number
      b.contact({ id: 4, name: 'Quark Zwilling OG', vatNumber: 'ATU11112222' });
      // not twins: the name differs by case, and a VAT number the check refuses is no twin of anything
      b.contact({ id: 5, name: 'quark zwilling og', vatNumber: 'ATU1' });
      b.contact({ id: 6, name: 'Quark Sechster', vatNumber: 'ATU1' });
    });
    expect(plan.contacts).toHaveLength(6);
    expect(count(plan, 'contact_vat_id_shared')).toBe(3);
    expect(count(plan, 'contact_name_shared')).toBe(3);
    expect(count(plan, 'contact_vat_id_refused')).toBe(2);
  });

  it('every flag at once, with the other codes of a contact: the codes of a contact are exactly these', () => {
    const plan = planOf(syntheticExport());
    expect(contactCodes(plan)).toEqual([
      // 901 organisation, 902 its person, 903 no name, 904 a VAT number the check refuses, 905 and 906 twins; every address has a country reference
      'contact_country_unresolved:5',
      'contact_name_missing:1',
      'contact_name_shared:2',
      'contact_person_entry:1',
      'contact_vat_id_refused:1',
      'contact_vat_id_shared:2',
    ]);
    expect(plan.contacts.map((contact) => contact.sourceId)).toEqual(['901', '902', '904', '905', '906']);
    // the twins are two contacts with their own customer numbers
    expect(byId(plan, '905')?.customerNumber).toBe('KD-9005');
    expect(byId(plan, '906')?.customerNumber).toBe('KD-9006');
  });
});

describe('persons of an organisation and further addresses (ADR-0071)', () => {
  const keys = (b: ExportBuilder): void => {
    b.wayKey(2, 'Arbeit', 'COMM_WAY_KEY_WORK').wayKey(3, 'Fax', 'COMM_WAY_KEY_FAX').wayKey(8, 'Rechnungsadresse', 'COMM_WAY_KEY_INVOICE_ADDRESS').wayKey(5, ' ', 'COMM_WAY_KEY_EMPTY');
  };

  it('a person stays a contact when its organisation does not come in, is a person itself, or a document names it', () => {
    const plan = single((b) => {
      b.contact({ id: 1, name: 'Thud Handels GmbH' }).contact({ id: 2, name: null });
      b.contact({ id: 3, person: true, parent: 1 }).contact({ id: 4, person: true, parent: 2 }).contact({ id: 5, person: true, parent: 99 }).contact({ id: 6, person: true, parent: 3 }).contact({ id: 7, person: true, parent: 1 });
      b.accountingType(101, 'Zzyzx Papier', '6000');
      b.invoice({ id: 1, date: '2026-02-01', status: '200', contact: 7, positions: [{ rate: 20, net: 10000 }] });
    });
    expect(plan.contacts.filter((contact) => contact.becomesPerson).map((contact) => contact.sourceId)).toEqual(['3']);
    expect(count(plan, 'contact_person_kept_named')).toBe(1);
    expect(count(plan, 'contact_person_kept_no_organisation')).toBe(3);
    expect(byId(plan, '7')).toMatchObject({ organisationSourceId: '1', becomesPerson: false });
  });

  it('an invoice of a closed year names a person too', () => {
    const plan = single((b) => {
      b.contact({ id: 1, name: 'Thud Handels GmbH' }).contact({ id: 3, person: true, parent: 1 });
      b.accountingType(101, 'Zzyzx Papier', '6000');
      b.invoice({ id: 1, date: '2024-02-01', contact: 3, positions: [{ rate: 20, net: 10000 }] });
    });
    expect(byId(plan, '3')?.becomesPerson).toBe(false);
  });

  it('further addresses: one entry per kind, the invoice address for e-invoices, repeats dropped, fax and web counted', () => {
    const plan = single((b) => {
      keys(b);
      b.contact({ id: 1, name: 'Thud Handels GmbH', email: 'office@thud.example', phone: '+43 732 55', buyerReference: 'KST 7' });
      b.way(1, { type: 'EMAIL', value: 'rechnung@thud.example', key: 8 });
      b.way(1, { type: 'EMAIL', value: 'werk@thud.example', key: 2 });
      b.way(1, { type: 'PHONE', value: '+43 732 66', key: 2 });
      b.way(1, { type: 'EMAIL', value: 'OFFICE@thud.example', key: 2 });
      b.way(1, { type: 'PHONE', value: '+43732 55', key: 2 });
      b.way(1, { type: 'PHONE', value: '+43 732 77', key: 3 });
      b.way(1, { type: 'WEB', value: 'https://thud.example' });
      b.way(1, { type: 'EMAIL', value: 'sonst@thud.example', key: 5 });
    });
    expect(byId(plan, '1')).toMatchObject({ email: 'office@thud.example', eInvoiceAddress: 'rechnung@thud.example', buyerReference: 'KST 7', waysLeftOut: 2 });
    expect(byId(plan, '1')?.entries.map((entry) => [entry.department, entry.email, entry.phone])).toEqual([
      ['Arbeit', 'werk@thud.example', '+43 732 66'],
      [UNNAMED_KIND, 'sonst@thud.example', null],
    ]);
    expect(count(plan, 'contact_further_address')).toBe(2);
    expect(count(plan, 'contact_way_left_out')).toBe(2);
    expect(count(plan, 'contact_e_invoice_address')).toBe(1);
  });

  it('takes at most 100 further addresses and never cuts an e-mail address', () => {
    const long = `${'a'.repeat(64)}@${`${'b'.repeat(60)}.`.repeat(3)}example`;
    expect(long.length).toBeGreaterThan(200);
    const plan = single((b) => {
      keys(b);
      b.contact({ id: 1, name: 'Thud Handels GmbH', email: long });
      b.way(1, { type: 'EMAIL', value: long, key: 8 });
      for (let index = 0; index < 103; index += 1) b.way(1, { type: 'PHONE', value: `+43 732 ${1000 + index}`, key: 2 });
    });
    // the first number is the contact's own
    expect(byId(plan, '1')).toMatchObject({ email: null, eInvoiceAddress: null, waysLeftOut: 2 });
    expect(byId(plan, '1')?.entries).toHaveLength(100);
    expect(byId(plan, '1')?.entries.every((entry) => entry.email === null)).toBe(true);
    expect(count(plan, 'contact_email_too_long')).toBe(1);
  });

  it('without the table of kinds nothing is for invoices; an invoice address that is no e-mail address becomes an entry', () => {
    const without = single((b) => {
      b.contact({ id: 1, email: 'a@thud.example' });
      b.way(1, { type: 'EMAIL', value: 'b@thud.example', key: 8 });
    });
    expect(byId(without, '1')?.eInvoiceAddress).toBeNull();
    expect(byId(without, '1')?.entries).toMatchObject([{ department: UNNAMED_KIND, email: 'b@thud.example' }]);
    const broken = single((b) => {
      keys(b);
      b.contact({ id: 1, email: 'a@thud.example' });
      b.way(1, { type: 'EMAIL', value: 'no address', key: 8 });
    });
    expect(byId(broken, '1')?.eInvoiceAddress).toBeNull();
    expect(byId(broken, '1')?.entries).toMatchObject([{ department: 'Rechnungsadresse', email: 'no address' }]);
  });
});

describe('the plan does not depend on years, on the closed or open choice, or on invoices', () => {
  const build = (b: ExportBuilder): void => {
    b.contact({ id: 1, name: 'Thud Handels GmbH' }).contact({ id: 2, name: 'Blorp Zweiter KG' }).contact({ id: 3, name: null });
    // an invoice of a closed year refers to contact 1; none refers to 2
    b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha').transaction(301, 201, '2024-03-10', { amount: 12000 });
    b.invoice({ id: 6001, date: '2024-03-01', contact: 1, positions: [{ rate: 20, net: 10000 }] });
    b.link({ object: 'Invoice', documentId: 6001, transaction: 301, amount: 12000, date: '2024-03-10' });
  };

  it('all years closed, some open, none closed: the same contacts', () => {
    const [closed, open, none] = [{ closedThroughYear: 2025 }, { closedThroughYear: 2023, cutover: '2026-01-01' }, { closedThroughYear: null }].map((options) => single(build, options));
    expect(closed?.contacts.map((contact) => contact.sourceId)).toEqual(['1', '2']);
    expect(open?.contacts).toEqual(closed?.contacts);
    expect(none?.contacts).toEqual(closed?.contacts);
  });

  it('without the resource files the plan has no contacts and says nothing about them', () => {
    const exported = syntheticExport();
    const data = { ...toExportData(exported), rows: { ...exported.resources, contacts: [], contactAddresses: [], communicationWays: [] } };
    const plan = buildPlan(data, fileChecksOf(exported), OPTIONS);
    expect(plan.contacts).toEqual([]);
    expect(contactCodes(plan)).toEqual([]);
  });

  it('the fingerprint follows the fields that are read: another row of the source changes it, a field nobody reads does not', () => {
    const [a, b, c] = [{ name: 'Thud Handels GmbH' }, { name: 'Thud Handels GmbH' }, { name: 'Thud Handels AG' }].map((spec, index) =>
      single((builder) => {
        builder.contact({ id: 1, ...spec });
        if (index === 1) (builder.resources.contacts[0] as Record<string, unknown>)['futureField'] = 2;
      }),
    );
    expect(byId(a as ImportPlan, '1')?.fingerprint).toBe(byId(b as ImportPlan, '1')?.fingerprint);
    expect(byId(a as ImportPlan, '1')?.fingerprint).not.toBe(byId(c as ImportPlan, '1')?.fingerprint);
  });

  it('the invoices of the plan for open years point at the one list of contacts; a contact that is not planned is missing for them', () => {
    const plan = single((b) => {
      b.contact({ id: 33 }).contact({ id: 34, name: null });
      b.accountingType(101, 'Zzyzx Papier', '6000');
      b.invoice({ id: 1, date: '2026-02-01', status: '200', contact: 33, positions: [{ rate: 20, net: 10000 }] });
      b.invoice({ id: 2, date: '2026-02-02', status: '200', contact: 34, positions: [{ rate: 20, net: 10000 }] });
    });
    expect(plan.openInvoiceCandidates.map((candidate) => [candidate.sourceId, candidate.contactSourceId])).toEqual([
      ['1', '33'],
      ['2', null],
    ]);
    expect(plan.contacts.map((contact) => contact.sourceId)).toEqual(['33']);
  });
});

describe('the report', () => {
  it('says how many contacts are planned and, in a dry run, that nothing is written; holds no value of a contact', () => {
    const plan = planOf(syntheticExport());
    const report = buildReport(plan, 'dry_run');
    expect(report.planned.contacts).toBe(4);
    expect(report.planned.contactPersons).toBe(1);
    const text = formatReport(report);
    expect(text).toContain('contacts: 4 (planned, nothing is written)');
    expect(text).toContain('contact_name_missing [skipped] contact: 1');
    expect(text).toContain('contact_vat_id_refused [flagged] contact: 1');
    const visible = JSON.stringify(report) + text;
    for (const secret of [...FIXTURE_SECRETS, 'Quark Einzel e.U.']) expect(visible, secret).not.toContain(secret);
    expect(JSON.stringify(report)).not.toContain(byId(plan, '901')?.fingerprint as string);
  });
});
