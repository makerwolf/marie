/**
 * A synthetic sevdesk export for tests: clearly invented data (every name carries a marker such as "Zzyzx"), built from
 * code, with tiny generated file bytes (the repository holds no documents or images, scripts/check-files.mjs). It has
 * the shape of what `scripts/sevdesk-export.mjs` writes, including fields the importer does not know.
 *
 * Not part of the public API; tests of this package and of the server import it as `@marie/import-sevdesk/testing`.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { samplePdf, samplePng, sampleJpeg } from '@marie/files/testing';
import { MANIFEST_FILE_NAME, MANIFEST_VERSION, type Manifest, type ManifestFile } from './manifest.js';
import { RESOURCE_FILES, checkFileBytes, type ExportData, type FileCheck, type ResourceName } from './export-reader.js';

/** The IBAN of the first check account of the synthetic export (valid check digits). */
export const BANK_IBAN = 'AT483200000012345864';

/** Values that must never show up in a report or on the console. */
export const FIXTURE_SECRETS = [
  'Zzyzx Papier',
  'Quux Beratung',
  'Plugh Reisen',
  'Fixture Bank Alpha',
  'Fixture Cash Desk',
  'Xyzzy Lieferant',
  'ATU99887766',
  'AT611904300234573201',
  'AT483200000012345864',
  'Plover Girokonto',
  'Plover Verwendungszweck',
  'RN-2024-0042',
  'Bürobedarf Marke Foo',
  '5001',
  '99911',
  'Corge Kunde GmbH',
  'Grault Strasse 7',
  'KD-4711',
  'ATU11223344',
  'Garply Kundenmail',
  'Thud Handels GmbH',
  'KD-9001',
  'ATU55667788',
  'Blorp Gasse 3',
  'office@thud-handels.example',
  '+43 732 55 55 55',
  'Wibble Zork',
  'KD-9002',
  'Quark Zwilling OG',
  'ATU66778899',
  'ATU1234',
  'Snark Strasse 5',
  'Quark Einzel e.U.',
  'KD-9004',
  'KD-9005',
  'KD-9006',
  'RE-2026-0042',
  'Waldo Leistung Marke Fred',
  '120.00',
  '600.00',
  '1200.00',
] as const;

export interface SyntheticExport {
  readonly resources: Record<ResourceName, unknown[]>;
  /** File name under `files/` to bytes. */
  readonly files: Map<string, Uint8Array>;
  /** The record of `/SevClient` (company data of the account); `writeExport` writes `undocumented_SevClient.json` when it is set. */
  sevClient?: Record<string, unknown>;
  /** The kinds of communication ways (`communicationWayKeys.json`); absent or empty: the export has none. */
  readonly communicationWayKeys?: unknown[];
}

/**
 * The company record of an invented account, with the field names of the old system (all values text or null, a reference is
 * `{id, objectName}`). Every value carries a marker (`Zzyzx`) so a test can see where it ended up.
 */
export const SYNTHETIC_SEV_CLIENT: Readonly<Record<string, unknown>> = {
  id: '99001',
  objectName: 'SevClient',
  name: 'Zzyzx Beispiel Werkstatt',
  addressStreet: 'Zzyzxgasse 12/3',
  addressZip: '9999',
  addressCity: 'Zzyzxdorf',
  addressCountry: { id: '1', objectName: 'StaticCountry' },
  vatNumber: 'ATU00000000',
  taxNumber: '00 000/0000',
  contactEmail: 'office@zzyzx.example',
  contactPhone: '+43 000 0000000',
  website: 'https://zzyzx.example',
  bankIban: 'AT61 1904 3002 3457 3201',
  bankBic: 'ZZYZATXX',
  bankAccountHolder: 'Zzyzx Kontoinhaber',
  companyRegister: 'FN 000000 z',
  invoiceTimeToPay: '14',
  printPdfFooter: 'Zzyzx Fusszeile: Danke für Ihren Auftrag.',
  smallSettlement: '0',
  addressLine2: null,
  logo: 'Zzyzx-logo.png',
};

const cents = (value: number): string => `${value < 0 ? '-' : ''}${Math.floor(Math.abs(value) / 100)}.${String(Math.abs(value) % 100).padStart(2, '0')}`;
const ref = (id: number | string, objectName: string): { id: string; objectName: string } => ({ id: String(id), objectName });
const at = (date: string): string => `${date}T00:00:00+01:00`;

interface PositionSpec {
  readonly account: number;
  readonly rate: number;
  readonly net: number;
  readonly comment?: string;
}
const taxOf = (net: number, rate: number): number => Math.round((net * rate) / 100);

export class ExportBuilder {
  readonly resources = Object.fromEntries(Object.keys(RESOURCE_FILES).map((name) => [name, [] as unknown[]])) as Record<ResourceName, unknown[]>;
  readonly files = new Map<string, Uint8Array>();
  readonly communicationWayKeys: unknown[] = [];
  #way = 0;
  #position = 0;
  #log = 0;

  accountingType(id: number, name: string, number: string, translationCode?: string): this {
    this.resources.accountingTypes.push({ id: String(id), objectName: 'AccountingType', name, skrAt: number, skr03: '1234', hidden: '0', futureField: { nested: true }, ...(translationCode !== undefined && { translationCode }) });
    return this;
  }

  checkAccount(id: number, name: string, extra: { readonly iban?: string; readonly type?: string } = {}): this {
    this.resources.checkAccounts.push({ id: String(id), objectName: 'CheckAccount', name, type: extra.type ?? 'offline', currency: 'EUR', ...(extra.iban !== undefined && { iban: extra.iban }), surprise: [1, 2, 3] });
    return this;
  }

  /**
   * A bank transaction as sevdesk exports it (the fields `packages/bank/src/sevdesk.ts` reads). `amount` is in cents and signed
   * (a JSON number, as the real ones are; a string is written as given, for a row that cannot be read); the default is a
   * payment of 1.00 out.
   */
  transaction(id: number, checkAccount: number, valueDate: string, options: { readonly amount?: number | string; readonly purpose?: string; readonly payee?: string; readonly iban?: string } = {}): this {
    const amount = options.amount ?? -100;
    this.resources.checkAccountTransactions.push({
      id: String(id),
      objectName: 'CheckAccountTransaction',
      checkAccount: ref(checkAccount, 'CheckAccount'),
      valueDate: at(valueDate),
      entryDate: at(valueDate),
      amount: typeof amount === 'number' ? amount / 100 : amount,
      status: '100',
      payeePayerName: options.payee ?? 'Xyzzy Lieferant',
      payeePayerAcctNo: options.iban ?? 'AT611904300234573201',
      paymtPurpose: options.purpose ?? 'Plover Verwendungszweck',
    });
    return this;
  }

  /**
   * A payment link, as the real ones look: `amountPaid` is a JSON number signed from the bank's point of view (negative
   * for an expense voucher, positive for a revenue voucher and an invoice). `amount` is the size in cents; it is signed
   * by the document it pays unless `raw` is set, in which case it is written as given (a string stays a string).
   * `object` is `Voucher` or `Invoice` (or anything else, for an unsupported one).
   */
  link(spec: {
    readonly object: string;
    readonly documentId: number | string;
    readonly transaction: number | null;
    readonly amount: number | string;
    readonly date: string | null;
    readonly raw?: boolean;
    readonly toStatus?: string;
  }): this {
    this.#log += 1;
    const document = spec.object === 'Voucher' ? this.resources.vouchers.find((row) => (row as { id: string }).id === String(spec.documentId)) : undefined;
    const outgoing = (document as { creditDebit?: string } | undefined)?.creditDebit === 'C';
    const amountPaid = typeof spec.amount !== 'number' ? spec.amount : spec.raw === true ? spec.amount / 100 : ((outgoing ? -1 : 1) * spec.amount) / 100;
    this.resources.transactionLog.push({
      id: String(9000 + this.#log),
      objectName: 'CheckAccountTransactionLog',
      object: ref(spec.documentId, spec.object),
      ...(spec.transaction !== null && { checkAccountTransaction: ref(spec.transaction, 'CheckAccountTransaction') }),
      amountPaid,
      ...(spec.date !== null && { bookingDate: at(spec.date) }),
      fromStatus: 100,
      toStatus: Number(spec.toStatus ?? '400'),
    });
    return this;
  }

  voucher(spec: {
    readonly id: number;
    readonly date: string | null;
    readonly direction?: 'C' | 'D';
    readonly status?: string;
    readonly currency?: string | null;
    readonly supplier?: string;
    readonly description?: string;
    readonly positions: readonly PositionSpec[];
    readonly file?: Uint8Array | 'missing' | null;
    readonly payDate?: string;
    readonly paidAmount?: number;
    /** The tax set of a voucher of tax type `custom` (an id). */
    readonly taxSet?: number;
    /** Units of the foreign currency per euro: the voucher and its positions then carry the `…ForeignCurrency` sums (the amounts given are the Euro ones). */
    readonly foreignAmounts?: { readonly perEuro: number };
    /** The voucher was made from this voucher (a template of type `RV`): its `origin`. */
    readonly origin?: number;
    readonly extra?: Record<string, unknown>;
  }): this {
    const net = spec.positions.reduce((sum, p) => sum + p.net, 0);
    const tax = spec.positions.reduce((sum, p) => sum + taxOf(p.net, p.rate), 0);
    const toForeign = (amount: number): string => cents(Math.round(amount * (spec.foreignAmounts?.perEuro ?? 1)));
    const foreign = spec.foreignAmounts === undefined ? {} : { sumNetForeignCurrency: toForeign(net), sumTaxForeignCurrency: toForeign(tax), sumGrossForeignCurrency: toForeign(net + tax) };
    const hasDocument = spec.file !== null && spec.file !== undefined;
    const row: Record<string, unknown> = {
      id: String(spec.id),
      objectName: 'Voucher',
      voucherDate: spec.date === null ? null : at(spec.date),
      supplierName: spec.supplier ?? 'Zzyzx Papier',
      description: spec.description ?? `RN-${spec.id}`,
      vatNumber: 'ATU99887766',
      iban: 'AT611904300234573201',
      status: spec.status ?? '1000',
      creditDebit: spec.direction ?? 'C',
      voucherType: 'VOU',
      currency: spec.currency === undefined ? 'EUR' : spec.currency,
      taxType: 'custom',
      sumNet: cents(net),
      sumTax: cents(tax),
      sumGross: cents(net + tax),
      ...foreign,
      ...(hasDocument && { document: ref(900000 + spec.id, 'Document') }),
      ...(spec.payDate !== undefined && { payDate: at(spec.payDate) }),
      ...(spec.paidAmount !== undefined && { paidAmount: cents(spec.paidAmount) }),
      ...(spec.taxSet !== undefined && { taxSet: ref(spec.taxSet, 'TaxSet') }),
      ...(spec.origin !== undefined && { origin: ref(spec.origin, 'Voucher') }),
      mysteryField: { a: 1 },
      ...spec.extra,
    };
    this.resources.vouchers.push(row);
    spec.positions.forEach((p) => this.#voucherPosition(spec.id, p, spec.foreignAmounts?.perEuro));
    if (spec.file instanceof Uint8Array) this.files.set(`voucher-${spec.id}.${spec.file[0] === 0x25 ? 'pdf' : spec.file[0] === 0x89 ? 'png' : 'jpg'}`, spec.file);
    return this;
  }

  /**
   * A template of recurring vouchers (type `RV`): never paid, with the interval (ISO 8601 text, as the old system writes it), the start and optionally the
   * end, and its file (`files/voucher-<id>.<ext>`) when given. The vouchers made from it are ordinary vouchers with `origin` set to its id.
   */
  recurringVoucher(spec: {
    readonly id: number;
    readonly supplier?: string;
    readonly description?: string;
    readonly interval?: string;
    readonly start?: string | null;
    readonly end?: string;
    readonly positions?: readonly PositionSpec[];
    readonly file?: Uint8Array | null;
    /** The currency of the template (default EUR). */
    readonly currency?: string;
  }): this {
    const positions = spec.positions ?? [{ account: 101, rate: 20, net: 1000 }];
    this.voucher({
      id: spec.id,
      date: spec.start === undefined ? '2024-01-10' : spec.start,
      status: '100',
      supplier: spec.supplier ?? 'Zzyzx Papier',
      description: spec.description ?? `Vertrag ${spec.id}`,
      positions,
      file: spec.file ?? null,
      ...(spec.currency !== undefined && { currency: spec.currency }),
      extra: {
        voucherType: 'RV',
        recurringInterval: spec.interval ?? 'P0Y1M',
        recurringStartDate: spec.start === null ? null : at(spec.start ?? '2024-01-10'),
        ...(spec.end !== undefined && { recurringEndDate: at(spec.end) }),
      },
    });
    return this;
  }

  #voucherPosition(voucherId: number, p: PositionSpec, perEuro?: number): void {
    this.#position += 1;
    const tax = taxOf(p.net, p.rate);
    const toForeign = (amount: number): string => cents(Math.round(amount * (perEuro ?? 1)));
    this.resources.voucherPositions.push({
      id: String(70000 + this.#position),
      objectName: 'VoucherPos',
      voucher: ref(voucherId, 'Voucher'),
      accountingType: ref(p.account, 'AccountingType'),
      taxRate: String(p.rate),
      net: '0',
      sumNet: cents(p.net),
      sumTax: cents(tax),
      sumGross: cents(p.net + tax),
      ...(perEuro !== undefined && { sumNetForeignCurrency: toForeign(p.net), sumTaxForeignCurrency: toForeign(tax), sumGrossForeignCurrency: toForeign(p.net + tax) }),
      comment: p.comment ?? 'Bürobedarf Marke Foo',
      isAsset: '0',
    });
  }

  /** A voucher position that points at a voucher that is not in the export. */
  orphanPosition(): this {
    this.resources.voucherPositions.push({ id: '79999', voucher: ref(99911, 'Voucher'), accountingType: ref(101, 'AccountingType'), taxRate: '20', sumNet: '1.00', sumTax: '0.20', sumGross: '1.20' });
    return this;
  }

  /**
   * A contact of the export: an organisation (`name`), or with `person: true` a person (the first and family name of the spec, else Waldo Fred),
   * or with `name: null` one without any name. `parent`: the organisation of a person. `street` may hold several lines; `noAddress` leaves the
   * address row out. `phone`: a communication way of type PHONE.
   */
  contact(spec: {
    readonly id: number;
    readonly name?: string | null;
    readonly person?: boolean;
    readonly surename?: string;
    readonly familyname?: string;
    readonly parent?: number;
    readonly customerNumber?: string;
    readonly vatNumber?: string;
    readonly street?: string;
    readonly zip?: string;
    readonly city?: string;
    readonly email?: string;
    readonly phone?: string;
    readonly timeToPay?: number;
    readonly noAddress?: boolean;
    readonly buyerReference?: string;
  }): this {
    const named = spec.name === undefined ? 'Corge Kunde GmbH' : spec.name;
    this.resources.contacts.push({
      id: String(spec.id),
      objectName: 'Contact',
      ...(spec.person === true ? { surename: spec.surename ?? 'Waldo', familyname: spec.familyname ?? 'Fred' } : named !== null && { name: named }),
      ...(spec.parent !== undefined && { parent: ref(spec.parent, 'Contact') }),
      customerNumber: spec.customerNumber ?? 'KD-4711',
      vatNumber: spec.vatNumber ?? 'ATU11223344',
      ...(spec.timeToPay !== undefined && { defaultTimeToPay: String(spec.timeToPay) }),
      ...(spec.buyerReference !== undefined && { buyerReference: spec.buyerReference }),
      futureField: 1,
    });
    if (spec.noAddress !== true) this.resources.contactAddresses.push({ id: String(50000 + spec.id), objectName: 'ContactAddress', contact: ref(spec.id, 'Contact'), street: spec.street ?? 'Grault Strasse 7', zip: spec.zip ?? '1010', city: spec.city ?? 'Wien', country: ref(1, 'StaticCountry') });
    if (spec.email !== undefined) this.resources.communicationWays.push({ id: String(60000 + spec.id), objectName: 'CommunicationWay', contact: ref(spec.id, 'Contact'), type: 'EMAIL', value: spec.email, main: '1' });
    if (spec.phone !== undefined) this.resources.communicationWays.push({ id: String(65000 + spec.id), objectName: 'CommunicationWay', contact: ref(spec.id, 'Contact'), type: 'PHONE', value: spec.phone, main: '1' });
    return this;
  }

  /** A kind of communication way, as the public description of the old system names them. */
  wayKey(id: number, name: string, translationCode: string): this {
    this.communicationWayKeys.push({ id: String(id), objectName: 'CommunicationWayKey', name, translationCode });
    return this;
  }

  /** A further communication way of a contact. Its id is above those `contact` makes. */
  way(contact: number, spec: { readonly type: 'EMAIL' | 'PHONE' | 'MOBILE' | 'WEB'; readonly value: string; readonly key?: number; readonly main?: boolean }): this {
    this.#way += 1;
    this.resources.communicationWays.push({
      id: String(70000 + this.#way),
      objectName: 'CommunicationWay',
      contact: ref(contact, 'Contact'),
      type: spec.type,
      value: spec.value,
      main: spec.main === true ? '1' : '0',
      ...(spec.key !== undefined && { key: ref(spec.key, 'CommunicationWayKey') }),
    });
    return this;
  }

  /** A number series of the old system (`undocumented_SevSequence`): the object it numbers, its type, its format and the next counter, all text. */
  sequence(forObject: string, type: string, format: string, nextSequence: string): this {
    this.resources.sequences.push({ id: String(90000 + this.resources.sequences.length), objectName: 'SevSequence', forObject, type, format, nextSequence, futureField: 1 });
    return this;
  }

  /** A unit of the export (`code`: UN/ECE recommendation 20; null: none). */
  unit(id: number, code: string | null, name = 'Zzyzx Einheit'): this {
    this.resources.units.push({ id: String(id), objectName: 'Unity', name, uneceTradeUnitCode: code });
    return this;
  }

  /** A part of the export (`parts.json`; ADR-0036). `price` is the net price in cents; `stock` marks stock keeping; `status` defaults to 100 (active). */
  part(spec: {
    readonly id: number;
    readonly name?: string | null;
    readonly number?: string | null;
    readonly text?: string;
    readonly price?: number | string | null;
    readonly priceGross?: number;
    readonly unit?: number;
    readonly status?: string;
    readonly stock?: boolean;
  }): this {
    this.resources.parts.push({
      id: String(spec.id),
      objectName: 'Part',
      ...(spec.name !== null && { name: spec.name ?? 'Zork Artikel' }),
      partNumber: spec.number === undefined ? `ART-${spec.id}` : spec.number,
      ...(spec.text !== undefined && { text: spec.text }),
      ...(spec.unit !== undefined && { unity: ref(spec.unit, 'Unity') }),
      ...(spec.price !== null && { priceNet: typeof spec.price === 'string' ? spec.price : cents(spec.price ?? 5000) }),
      ...(spec.priceGross !== undefined && { price: cents(spec.priceGross) }),
      taxRate: '20',
      status: spec.status ?? '100',
      stockEnabled: spec.stock === true ? '1' : '0',
      pricePurchase: '1.50',
      category: ref(77, 'Category'),
      futureField: 1,
    });
    return this;
  }

  invoice(spec: {
    readonly id: number;
    readonly date: string;
    readonly status?: string;
    readonly taxType?: string;
    readonly positions: readonly { readonly rate: number; readonly net: number; readonly quantity?: string; readonly price?: number; readonly discount?: string; readonly isPercentage?: boolean; readonly unit?: number; readonly text?: string; readonly part?: number }[];
    readonly payDate?: string;
    /** `RE` (the default), `SR`, `AR` and so on. */
    readonly type?: string;
    /** The number; `null`: none. Default `RE-<id>`. */
    readonly number?: string | null;
    /** The contact id; `null`: none. Default 33. */
    readonly contact?: number | null;
    /** The invoice this one cancels (`origin`). */
    readonly origin?: number;
    /** The order (estimate) this invoice was made from (`origin` with `objectName` `Order`). */
    readonly originOrder?: number;
    /** A PDF with this salt is stored for the invoice; `null`: none. Default: a PDF. */
    readonly file?: Uint8Array | null;
    readonly extra?: Record<string, unknown>;
  }): this {
    const net = spec.positions.reduce((sum, p) => sum + p.net, 0);
    const tax = spec.positions.reduce((sum, p) => sum + taxOf(p.net, p.rate), 0);
    this.resources.invoices.push({
      id: String(spec.id),
      objectName: 'Invoice',
      invoiceNumber: spec.number === undefined ? `RE-${spec.id}` : spec.number,
      invoiceDate: at(spec.date),
      deliveryDate: at(spec.date),
      status: spec.status ?? '1000',
      invoiceType: spec.type ?? 'RE',
      currency: 'EUR',
      taxType: spec.taxType ?? 'default',
      sumNet: cents(net),
      sumTax: cents(tax),
      sumGross: cents(net + tax),
      taxRate: '0',
      timeToPay: '14',
      address: 'Corge Kunde GmbH\nGrault Strasse 7\n1010 Wien',
      headText: 'Waldo Leistung Marke Fred',
      footText: 'Garply Kundenmail',
      ...(spec.payDate !== undefined && { payDate: at(spec.payDate) }),
      ...(spec.contact !== null && { contact: ref(spec.contact ?? 33, 'Contact') }),
      ...(spec.origin !== undefined && { origin: ref(spec.origin, 'Invoice') }),
      ...(spec.originOrder !== undefined && { origin: ref(spec.originOrder, 'Order') }),
      unknownColumn: null,
      ...spec.extra,
    });
    spec.positions.forEach((p, index) => {
      this.#position += 1;
      const tax = taxOf(p.net, p.rate);
      this.resources.invoicePositions.push({
        id: String(80000 + this.#position),
        invoice: ref(spec.id, 'Invoice'),
        positionNumber: String(index),
        taxRate: String(p.rate),
        priceNet: cents(p.price ?? p.net),
        quantity: p.quantity ?? '1',
        ...(p.discount !== undefined && { discount: p.discount, isPercentage: p.isPercentage === true ? '1' : '0' }),
        ...(p.unit !== undefined && { unity: ref(p.unit, 'Unity') }),
        ...(p.part !== undefined && { part: ref(p.part, 'Part') }),
        sumNet: cents(p.net),
        sumTax: cents(tax),
        sumGross: cents(p.net + tax),
        name: 'Quux Beratung',
        ...(p.text !== undefined && { text: p.text }),
      });
    });
    if (spec.file !== null) this.files.set(`invoice-${spec.id}.pdf`, spec.file ?? samplePdf(`invoice-${spec.id}`));
    return this;
  }

  /**
   * An order of the old system (`orders.json`, `orderPositions.json`): by default an estimate (`AN`) that was sent (status 200). `optional`
   * marks a position as optional ("1"): it is not in the sums of the order, so the header sums leave it out. `sums` overrides the
   * header sums (cents) for a mismatch. The PDF is `order-<id>.pdf`; `file: null` leaves it out.
   */
  estimate(spec: {
    readonly id: number;
    readonly date: string;
    readonly status?: string;
    /** `AN` (the default), `AB`, `LI` and so on. */
    readonly type?: string;
    /** The number; `null`: none. Default `AN-<id>`. */
    readonly number?: string | null;
    readonly taxType?: string;
    readonly positions: readonly { readonly rate: number; readonly net: number; readonly optional?: boolean; readonly quantity?: string; readonly price?: number; readonly discount?: string; readonly isPercentage?: boolean; readonly unit?: number; readonly part?: number; readonly text?: string }[];
    /** The contact id; `null`: none. Default 33. */
    readonly contact?: number | null;
    readonly currency?: string | null;
    readonly sums?: { readonly net: number; readonly tax: number; readonly gross: number };
    readonly file?: Uint8Array | null;
    readonly extra?: Record<string, unknown>;
  }): this {
    const counted = spec.positions.filter((p) => p.optional !== true);
    const net = counted.reduce((sum, p) => sum + p.net, 0);
    const tax = counted.reduce((sum, p) => sum + taxOf(p.net, p.rate), 0);
    const sums = spec.sums ?? { net, tax, gross: net + tax };
    this.resources.orders.push({
      id: String(spec.id),
      objectName: 'Order',
      orderNumber: spec.number === undefined ? `AN-${spec.id}` : spec.number,
      orderDate: at(spec.date),
      orderType: spec.type ?? 'AN',
      status: spec.status ?? '200',
      currency: spec.currency === undefined ? 'EUR' : spec.currency,
      taxType: spec.taxType ?? 'default',
      smallSettlement: '0',
      sumNet: cents(sums.net),
      sumTax: cents(sums.tax),
      sumGross: cents(sums.gross),
      address: 'Corge Kunde GmbH\nGrault Strasse 7\n1010 Wien',
      headText: 'Waldo Angebot Marke Fred',
      footText: 'Garply Angebotsende',
      ...(spec.contact !== null && { contact: ref(spec.contact ?? 33, 'Contact') }),
      unknownColumn: null,
      ...spec.extra,
    });
    spec.positions.forEach((p, index) => {
      this.#position += 1;
      const posTax = taxOf(p.net, p.rate);
      this.resources.orderPositions.push({
        id: String(85000 + this.#position),
        order: ref(spec.id, 'Order'),
        positionNumber: String(index),
        taxRate: String(p.rate),
        priceNet: cents(p.price ?? p.net),
        quantity: p.quantity ?? '1',
        optional: p.optional === true ? '1' : '0',
        ...(p.discount !== undefined && { discount: p.discount, isPercentage: p.isPercentage === true ? '1' : '0' }),
        ...(p.unit !== undefined && { unity: ref(p.unit, 'Unity') }),
        ...(p.part !== undefined && { part: ref(p.part, 'Part') }),
        sumNet: cents(p.net),
        sumTax: cents(posTax),
        sumGross: cents(p.net + posTax),
        name: 'Quux Angebot',
        ...(p.text !== undefined && { text: p.text }),
      });
    });
    if (spec.file !== null) this.files.set(`order-${spec.id}.pdf`, spec.file ?? samplePdf(`order-${spec.id}`));
    return this;
  }

  build(): SyntheticExport {
    return { resources: this.resources, files: this.files, communicationWayKeys: this.communicationWayKeys };
  }
}

/**
 * The small export that exercises every rule: see the comments for what each record is for. Cut-over 2026-01-01,
 * years up to 2025 closed; years 2023 to 2025.
 */
export function syntheticExport(extend?: (builder: ExportBuilder) => void): SyntheticExport {
  const b = new ExportBuilder();
  b.accountingType(101, 'Zzyzx Papier', '6000').accountingType(102, 'Quux Beratung', '4000').accountingType(103, 'Plugh Reisen', '7000');
  b.checkAccount(201, 'Fixture Bank Alpha', { iban: BANK_IBAN, type: 'online' }).checkAccount(202, 'Fixture Cash Desk');
  // each transaction is as large as the payment links to it (301 also covers a link that is refused); 309 cannot be read
  b.transaction(301, 201, '2024-03-10', { amount: -21800 }).transaction(302, 201, '2025-03-20', { amount: 120000 }).transaction(303, 202, '2025-02-01', { amount: 60000 });
  b.transaction(304, 201, '2024-05-10', { amount: -3100 }).transaction(305, 201, '2024-06-12', { amount: -9830 });
  b.transaction(306, 201, '2026-01-15', { amount: -1800 }).transaction(307, 201, '2023-11-05', { amount: -6000 });
  b.transaction(308, 201, '2025-09-10', { amount: -600 }).transaction(309, 201, '2025-07-10', { amount: 'not a number' });
  const pdf = (salt: string) => samplePdf(salt);

  // 2023: one voucher paid in full
  b.voucher({ id: 5000, date: '2023-11-02', positions: [{ account: 101, rate: 20, net: 5000 }], file: pdf('v5000') });
  b.link({ object: 'Voucher', documentId: 5000, transaction: 307, amount: 6000, date: '2023-11-05' });

  // 2024: paid in full, with a file
  b.voucher({ id: 5001, date: '2024-03-05', positions: [{ account: 101, rate: 20, net: 10000 }], file: pdf('v5001') });
  b.link({ object: 'Voucher', documentId: 5001, transaction: 301, amount: 12000, date: '2024-03-10' });
  // partial payments in two steps; two positions with different rates; the first part needs rounding
  b.voucher({
    id: 5002,
    date: '2024-05-02',
    status: '750',
    positions: [
      { account: 101, rate: 20, net: 4167 },
      { account: 103, rate: 10, net: 4000 },
    ],
    file: samplePng(2),
  });
  b.link({ object: 'Voucher', documentId: 5002, transaction: 304, amount: 3100, date: '2024-05-10' });
  b.link({ object: 'Voucher', documentId: 5002, transaction: 305, amount: 6300, date: '2024-06-12' });
  // two rates, paid in full by one payment
  b.voucher({
    id: 5003,
    date: '2024-06-01',
    positions: [
      { account: 101, rate: 20, net: 2000 },
      { account: 103, rate: 13, net: 1000 },
    ],
    file: sampleJpeg(3),
  });
  b.link({ object: 'Voucher', documentId: 5003, transaction: 305, amount: 3530, date: '2024-06-12' });
  // paid, but no payment link: pay date and "payment account unknown"
  b.voucher({ id: 5004, date: '2024-07-01', positions: [{ account: 103, rate: 20, net: 9900 }], file: pdf('v5004'), payDate: '2024-07-03' });
  // unpaid, and a draft
  b.voucher({ id: 5005, date: '2024-08-01', status: '100', positions: [{ account: 101, rate: 20, net: 1000 }], file: pdf('v5005') });
  b.voucher({ id: 5006, date: '2024-08-02', status: '50', positions: [{ account: 101, rate: 20, net: 1000 }], file: pdf('v5006') });

  // 2025: a revenue voucher paid on the cash desk; an invoice paid by bank; an overpaid voucher
  b.voucher({ id: 5007, date: '2025-01-20', direction: 'D', positions: [{ account: 102, rate: 20, net: 50000 }], file: pdf('v5007') });
  b.link({ object: 'Voucher', documentId: 5007, transaction: 303, amount: 60000, date: '2025-02-01' });
  b.invoice({ id: 6001, date: '2025-03-01', positions: [{ rate: 20, net: 100000 }] });
  b.link({ object: 'Invoice', documentId: 6001, transaction: 302, amount: 120000, date: '2025-03-20' });
  b.invoice({ id: 6002, date: '2025-04-01', status: '200', positions: [{ rate: 20, net: 1000 }] });
  b.invoice({ id: 6003, date: '2025-04-02', status: '100', positions: [{ rate: 20, net: 1000 }] });
  b.voucher({ id: 5017, date: '2025-05-05', positions: [{ account: 101, rate: 20, net: 1000 }], file: pdf('v5017') });
  b.link({ object: 'Voucher', documentId: 5017, transaction: 301, amount: 5000, date: '2025-05-06' });

  // not imported, for a reason: foreign currency, no positions, an orphan position, an implausible date, no currency, after the cut-over
  b.voucher({ id: 5008, date: '2025-02-02', currency: 'USD', positions: [{ account: 101, rate: 0, net: 1000 }], file: pdf('v5008') });
  b.voucher({ id: 5010, date: '2025-02-03', positions: [], file: pdf('v5010') });
  b.orphanPosition();
  b.voucher({ id: 5011, date: '1899-01-01', positions: [{ account: 101, rate: 20, net: 1000 }], file: pdf('v5011') });
  b.voucher({ id: 5016, date: '2025-06-01', currency: null, positions: [{ account: 101, rate: 20, net: 1000 }], file: pdf('v5016') });
  b.voucher({ id: 5012, date: '2026-02-01', status: '100', positions: [{ account: 101, rate: 20, net: 1000 }], file: pdf('v5012') });
  // dated before the cut-over, paid after it: nothing of it is imported (it is open at the boundary of the closed years)
  b.voucher({ id: 5013, date: '2025-12-20', positions: [{ account: 101, rate: 20, net: 1000 }], file: pdf('v5013') });
  b.link({ object: 'Voucher', documentId: 5013, transaction: 306, amount: 1200, date: '2026-01-15' });

  // dated in 2025, paid half in 2025 and half after the cut-over: imported with the first payment, flagged
  b.voucher({ id: 5020, date: '2025-09-01', status: '750', positions: [{ account: 101, rate: 20, net: 1000 }], file: pdf('v5020') });
  b.link({ object: 'Voucher', documentId: 5020, transaction: 308, amount: 600, date: '2025-09-10' });
  b.link({ object: 'Voucher', documentId: 5020, transaction: 306, amount: 600, date: '2026-01-15' });

  // files: none at all, referenced but not in the export, the same bytes as another voucher, not a document (all paid, so they are imported)
  b.voucher({ id: 5014, date: '2025-07-01', positions: [{ account: 101, rate: 20, net: 1000 }], file: null });
  b.link({ object: 'Voucher', documentId: 5014, transaction: 301, amount: 1200, date: '2025-07-10' });
  b.voucher({ id: 5015, date: '2025-07-02', positions: [{ account: 101, rate: 20, net: 1000 }], file: 'missing' });
  b.link({ object: 'Voucher', documentId: 5015, transaction: 301, amount: 1200, date: '2025-07-10' });
  b.voucher({ id: 5018, date: '2025-07-03', positions: [{ account: 101, rate: 20, net: 1000 }], file: pdf('v5001') });
  b.link({ object: 'Voucher', documentId: 5018, transaction: 301, amount: 1200, date: '2025-07-10' });
  b.voucher({ id: 5019, date: '2025-07-04', positions: [{ account: 101, rate: 20, net: 1000 }], file: new TextEncoder().encode('<html>not a document</html>') });
  b.link({ object: 'Voucher', documentId: 5019, transaction: 309, amount: 1200, date: '2025-07-10' });

  // contacts (they are planned whatever the years): an organisation, a person of it, one without a name, one with a VAT number the check
  // refuses, and twins (the same name and the same VAT number)
  b.contact({ id: 901, name: 'Thud Handels GmbH', customerNumber: 'KD-9001', vatNumber: 'ATU55667788', street: 'Blorp Gasse 3', zip: '4020', city: 'Linz', email: 'office@thud-handels.example', phone: '+43 732 55 55 55', timeToPay: 14 });
  b.contact({ id: 902, person: true, surename: 'Wibble', familyname: 'Zork', parent: 901, customerNumber: 'KD-9002', vatNumber: '', street: 'Blorp Gasse 3', zip: '4020', city: 'Linz' });
  b.contact({ id: 903, name: null, customerNumber: 'KD-9003', vatNumber: '' });
  b.contact({ id: 904, name: 'Quark Einzel e.U.', customerNumber: 'KD-9004', vatNumber: 'ATU1234', street: 'Snark Strasse 5', zip: '1020', city: 'Wien' });
  b.contact({ id: 905, name: 'Quark Zwilling OG', customerNumber: 'KD-9005', vatNumber: 'ATU66778899', street: 'Snark Strasse 5', zip: '1020', city: 'Wien' });
  b.contact({ id: 906, name: 'Quark Zwilling OG', customerNumber: 'KD-9006', vatNumber: 'ATU66778899', street: 'Snark Strasse 5', zip: '1020', city: 'Wien' });

  // links that point nowhere or at something else
  b.link({ object: 'Voucher', documentId: 424242, transaction: 301, amount: 100, date: '2025-01-01' });
  b.link({ object: 'CreditNote', documentId: 1, transaction: 301, amount: 100, date: '2025-01-01' });

  extend?.(b);
  const exported = b.build();
  // a record that the paginated export listed twice
  exported.resources.vouchers.push(structuredClone(exported.resources.vouchers[0]));
  return exported;
}

/**
 * An export with one open year: expense vouchers of 2026 for every case of the plan for open years (cut-over 2026-11-30, closed
 * through 2025; booking accounts 101 and 103 for expenses, 102 for revenue; the bank account 201 and the cash desk 202).
 * Ids: 7001 unpaid; 7002 paid once in full through 201; 7003 a part payment; 7004 two payments that cover it; 7005 negative;
 * 7006 custom tax set 55, rate 10, unpaid; 7007 rate 0, unpaid; 7008 paid through the cash desk 202; 7009 paid without a link;
 * 7010 a payment with the opposite sign; 7011 a revenue voucher (an income receipt; `revenue: false` leaves it out); 7012 dated 2025-12-20, unpaid (open at the boundary);
 * 7013 paid only after the cut-over; 7014 total zero; 7015 paid in full through 201, no file.
 */
export function openYearExport(extend?: (builder: ExportBuilder) => void, options: { readonly revenue?: boolean } = {}): SyntheticExport {
  const b = new ExportBuilder();
  b.accountingType(101, 'Zzyzx Papier', '6000').accountingType(102, 'Quux Beratung', '4000').accountingType(103, 'Plugh Reisen', '7000');
  b.checkAccount(201, 'Fixture Bank Alpha', { iban: BANK_IBAN, type: 'online' }).checkAccount(202, 'Fixture Cash Desk');
  b.transaction(301, 201, '2026-03-10', { amount: -12000 }).transaction(302, 201, '2026-04-02', { amount: -6000 }).transaction(303, 201, '2026-05-04', { amount: -6000 });
  b.transaction(304, 202, '2026-06-01', { amount: -12000 }).transaction(305, 201, '2026-07-01', { amount: 12000 }).transaction(306, 201, '2026-12-10', { amount: -12000 });
  b.transaction(307, 201, '2026-08-01', { amount: -12000 }).transaction(308, 201, '2026-01-02', { amount: -100 });
  const pdf = (salt: string) => samplePdf(salt);
  const one = { account: 101, rate: 20, net: 10000 };
  b.voucher({ id: 7001, date: '2026-02-02', status: '100', positions: [one], file: pdf('o7001') });
  b.voucher({ id: 7002, date: '2026-03-05', positions: [one], file: pdf('o7002') });
  b.link({ object: 'Voucher', documentId: 7002, transaction: 301, amount: 12000, date: '2026-03-10' });
  b.voucher({ id: 7003, date: '2026-04-01', status: '750', positions: [one], file: pdf('o7003') });
  b.link({ object: 'Voucher', documentId: 7003, transaction: 302, amount: 6000, date: '2026-04-02' });
  b.voucher({ id: 7004, date: '2026-05-01', positions: [one], file: pdf('o7004') });
  b.link({ object: 'Voucher', documentId: 7004, transaction: 303, amount: 6000, date: '2026-05-04' });
  b.link({ object: 'Voucher', documentId: 7004, transaction: 302, amount: 6000, date: '2026-05-05' });
  b.voucher({ id: 7005, date: '2026-05-10', status: '100', positions: [{ account: 101, rate: 20, net: -5000 }], file: pdf('o7005') });
  b.voucher({ id: 7006, date: '2026-05-20', status: '100', taxSet: 55, positions: [{ account: 103, rate: 10, net: 4000 }], file: pdf('o7006') });
  b.voucher({ id: 7007, date: '2026-05-21', status: '100', positions: [{ account: 101, rate: 0, net: 3000 }], file: pdf('o7007') });
  b.voucher({ id: 7008, date: '2026-05-30', positions: [one], file: pdf('o7008') });
  b.link({ object: 'Voucher', documentId: 7008, transaction: 304, amount: 12000, date: '2026-06-01' });
  b.voucher({ id: 7009, date: '2026-06-10', positions: [one], file: pdf('o7009'), payDate: '2026-06-12' });
  b.voucher({ id: 7010, date: '2026-06-20', positions: [one], file: pdf('o7010') });
  b.link({ object: 'Voucher', documentId: 7010, transaction: 305, amount: 12000, date: '2026-07-01', raw: true });
  if (options.revenue !== false) b.voucher({ id: 7011, date: '2026-06-25', direction: 'D', status: '100', positions: [{ account: 102, rate: 20, net: 20000 }], file: pdf('o7011') });
  b.voucher({ id: 7012, date: '2025-12-20', status: '100', positions: [one], file: pdf('o7012') });
  b.voucher({ id: 7013, date: '2026-07-10', positions: [one], file: pdf('o7013') });
  b.link({ object: 'Voucher', documentId: 7013, transaction: 306, amount: 12000, date: '2026-12-10' });
  b.voucher({ id: 7014, date: '2026-07-15', status: '100', positions: [{ account: 101, rate: 20, net: 0 }], file: pdf('o7014') });
  b.voucher({ id: 7015, date: '2026-07-20', positions: [one], file: null });
  b.link({ object: 'Voucher', documentId: 7015, transaction: 307, amount: 12000, date: '2026-08-01' });
  extend?.(b);
  return b.build();
}

/**
 * Two settlements for an open-year export (ADR-0025, section 5; the bank account 201 and the contact 33 are the caller's).
 * The first can be applied: transaction 501 (2026-08-12, +24.00) carries the payment of the invoice 8101 in full (+120.00) and of the expense
 * voucher 7101 in full (-96.00). The second cannot: transaction 502 (2026-08-20, +84.00) carries the invoice 8102 (+120.00), the expense voucher
 * 7103 (-96.00) and a revenue voucher 7102 (+60.00 here, +12.00 more on transaction 503), which is paid in two parts and so not planned.
 */
export function addSettlements(b: ExportBuilder): void {
  const pdf = (salt: string) => samplePdf(salt);
  b.transaction(501, 201, '2026-08-12', { amount: 2400 }).transaction(502, 201, '2026-08-20', { amount: 8400 });
  b.voucher({ id: 7101, date: '2026-08-05', positions: [{ account: 101, rate: 20, net: 8000 }], file: pdf('s7101') });
  b.invoice({ id: 8101, date: '2026-08-01', number: 'RE-2026-0101', positions: [{ rate: 20, net: 10000 }] });
  b.link({ object: 'Invoice', documentId: 8101, transaction: 501, amount: 12000, date: '2026-08-12' });
  b.link({ object: 'Voucher', documentId: 7101, transaction: 501, amount: 9600, date: '2026-08-12' });
  b.voucher({ id: 7103, date: '2026-08-06', positions: [{ account: 101, rate: 20, net: 8000 }], file: pdf('s7103') });
  b.voucher({ id: 7102, date: '2026-08-07', direction: 'D', positions: [{ account: 102, rate: 20, net: 6000 }], file: pdf('s7102') });
  b.invoice({ id: 8102, date: '2026-08-02', number: 'RE-2026-0102', positions: [{ rate: 20, net: 10000 }] });
  b.link({ object: 'Invoice', documentId: 8102, transaction: 502, amount: 12000, date: '2026-08-20' });
  b.link({ object: 'Voucher', documentId: 7103, transaction: 502, amount: 9600, date: '2026-08-20' });
  b.link({ object: 'Voucher', documentId: 7102, transaction: 502, amount: 6000, date: '2026-08-20' });
  // the rest of the revenue voucher comes on another day: a part payment, which the import does not plan
  b.transaction(503, 201, '2026-08-25', { amount: 1200 });
  b.link({ object: 'Voucher', documentId: 7102, transaction: 503, amount: 1200, date: '2026-08-25' });
}

export async function writeExport(directory: string, exported: SyntheticExport): Promise<void> {
  await mkdir(join(directory, 'files'), { recursive: true });
  for (const [name, file] of Object.entries(RESOURCE_FILES)) {
    const rows = exported.resources[name as ResourceName];
    await writeFile(join(directory, file), JSON.stringify({ total: rows.length, objects: rows }));
  }
  if (exported.sevClient !== undefined) await writeFile(join(directory, 'undocumented_SevClient.json'), JSON.stringify({ total: 1, objects: [exported.sevClient] }));
  const keys = exported.communicationWayKeys ?? [];
  if (keys.length > 0) await writeFile(join(directory, 'communicationWayKeys.json'), JSON.stringify({ total: keys.length, objects: keys }));
  for (const [name, bytes] of exported.files) await writeFile(join(directory, 'files', name), bytes);
  await writeManifestFor(directory);
}

/** Every file below `directory` except the manifest, as relative paths with forward slashes. */
async function listRelative(directory: string, prefix = ''): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await listRelative(directory, relative)));
    else if (relative !== MANIFEST_FILE_NAME) found.push(relative);
  }
  return found;
}

/**
 * Seals a directory the way the export script does: `manifest.json` listing every file in it with size and SHA-256.
 * Call it again after changing the directory on purpose. Returns the manifest written.
 */
export async function writeManifestFor(directory: string, options: { readonly createdAt?: string; readonly scriptVersion?: string } = {}): Promise<Manifest> {
  const createdAt = options.createdAt ?? '2026-11-29T10:00:00.000Z';
  const files: ManifestFile[] = [];
  for (const path of (await listRelative(directory)).sort()) {
    const bytes = await readFile(join(directory, path));
    files.push({
      path,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      fetchedAt: createdAt,
      requestPath: path.endsWith('.json') ? `/api/v1/${path.replace(/\.json$/, '')}` : null,
    });
  }
  const manifest: Manifest = { manifestVersion: MANIFEST_VERSION, sourceSystem: 'sevdesk', scriptVersion: options.scriptVersion ?? 'test', createdAt, files };
  await writeFile(join(directory, MANIFEST_FILE_NAME), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/**
 * A larger export of the same shapes: `documents` vouchers and as many invoices over the years 2019 to 2025, a third
 * of them paid in two parts, each with its own file bytes.
 */
export function largeSyntheticExport(documents: number): SyntheticExport {
  const b = new ExportBuilder();
  b.accountingType(101, 'Zzyzx Papier', '6000').accountingType(102, 'Quux Beratung', '4000').accountingType(103, 'Plugh Reisen', '7000');
  b.checkAccount(201, 'Fixture Bank Alpha').checkAccount(202, 'Fixture Cash Desk');
  for (let index = 0; index < documents; index += 1) {
    const year = 2019 + (index % 7);
    const month = String(1 + (index % 12)).padStart(2, '0');
    const day = String(1 + (index % 27)).padStart(2, '0');
    const date = `${year}-${month}-${day}`;
    const id = 100000 + index;
    const transaction = 400000 + index;
    b.transaction(transaction, 201 + (index % 2), date);
    const net = 1000 + (index % 97) * 137;
    b.voucher({
      id,
      date,
      status: index % 3 === 0 ? '750' : '1000',
      positions: [
        { account: 101 + (index % 3), rate: 20, net },
        { account: 101, rate: index % 2 === 0 ? 10 : 13, net: 333 + (index % 11) },
      ],
      file: samplePdf(`large-${index}`),
    });
    const gross = net + taxOf(net, 20) + 333 + (index % 11) + taxOf(333 + (index % 11), index % 2 === 0 ? 10 : 13);
    if (index % 3 === 0) {
      const first = Math.floor(gross / 3);
      b.link({ object: 'Voucher', documentId: id, transaction, amount: first, date });
      b.link({ object: 'Voucher', documentId: id, transaction, amount: gross - first, date: `${year}-12-28` });
    } else {
      b.link({ object: 'Voucher', documentId: id, transaction, amount: gross, date });
    }
    const invoiceId = 200000 + index;
    b.invoice({ id: invoiceId, date, positions: [{ rate: 20, net: 5000 + index }] });
    b.link({ object: 'Invoice', documentId: invoiceId, transaction, amount: 5000 + index + taxOf(5000 + index, 20), date });
  }
  return b.build();
}

/** The export as the reader would load it from a directory, without a directory. */
export function toExportData(exported: SyntheticExport): ExportData {
  const voucherFiles = new Map<string, string>();
  const invoiceFiles = new Map<string, string>();
  const orderFiles = new Map<string, string>();
  for (const name of exported.files.keys()) {
    const match = /^voucher-([^.]+)\./.exec(name);
    if (match?.[1] !== undefined) voucherFiles.set(match[1], name);
    const invoice = /^invoice-([^.]+)\./.exec(name);
    if (invoice?.[1] !== undefined) invoiceFiles.set(invoice[1], name);
    const order = /^order-([^.]+)\./.exec(name);
    if (order?.[1] !== undefined) orderFiles.set(order[1], name);
  }
  const keys = exported.communicationWayKeys ?? [];
  return { rows: exported.resources, missing: [], unreadable: [], voucherFiles, invoiceFiles, orderFiles, ...(keys.length > 0 && { extras: { keptOnly: {}, communicationWayKeys: keys } }) };
}

export function fileChecksOf(exported: SyntheticExport, maxBytes = 20 * 1024 * 1024): Map<string, FileCheck> {
  const checks = new Map<string, FileCheck>();
  const data = toExportData(exported);
  for (const [voucherId, name] of data.voucherFiles) checks.set(voucherId, checkFileBytes(exported.files.get(name) as Uint8Array, maxBytes));
  for (const [invoiceId, name] of data.invoiceFiles) checks.set(`invoice:${invoiceId}`, checkFileBytes(exported.files.get(name) as Uint8Array, maxBytes));
  for (const [orderId, name] of data.orderFiles) checks.set(`order:${orderId}`, checkFileBytes(exported.files.get(name) as Uint8Array, maxBytes));
  return checks;
}

/** What a request to the fake old system looked like (never the token itself: only whether the header was the expected one). */
export interface FakeRequest {
  readonly url: string;
  readonly method: string;
  readonly redirect: string | undefined;
  readonly authorized: boolean;
  /** The names of the request headers, lower case. */
  readonly headerNames: readonly string[];
  readonly hasBody: boolean;
}

export interface FakeSevdeskOptions {
  readonly exported?: SyntheticExport;
  /** The token the fake accepts; any other answers 401. */
  readonly token: string;
  /** The company record `/SevClient` answers with: default `exported.sevClient`, else `SYNTHETIC_SEV_CLIENT`; `null`: the endpoint answers 404. */
  readonly sevClient?: Record<string, unknown> | null;
  /** Answers before the default routing; `undefined` falls through. */
  readonly override?: (url: URL, request: FakeRequest, count: number) => Response | undefined | Promise<Response | undefined>;
}

const FAKE_ENDPOINTS: Readonly<Record<string, ResourceName>> = {
  '/Voucher': 'vouchers',
  '/VoucherPos': 'voucherPositions',
  '/Invoice': 'invoices',
  '/InvoicePos': 'invoicePositions',
  '/CheckAccount': 'checkAccounts',
  '/CheckAccountTransaction': 'checkAccountTransactions',
  '/CheckAccountTransactionLog': 'transactionLog',
  '/AccountingType': 'accountingTypes',
  '/Contact': 'contacts',
  '/ContactAddress': 'contactAddresses',
  '/CommunicationWay': 'communicationWays',
  '/Unity': 'units',
  '/Part': 'parts',
};
const FAKE_DOCUMENTED_EMPTY = new Set(['/CommunicationWayKey', '/AccountingContact', '/ContactCustomField', '/ContactCustomFieldSetting', '/Order', '/CreditNote', '/PrivateTransactionRule', '/Tag', '/TagRelation', '/OrderPos', '/CreditNotePos', '/ReceiptGuidance/forAllAccounts']);

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/**
 * A fake of the API of the old system over a synthetic export, for tests of the fetch: it answers `GET` with pages (`limit`, `offset`),
 * the voucher documents from the files of the export, generated PDFs for invoices, and 404 for the endpoints the export has no resource
 * for. It records every request. No network is used.
 */
export function fakeSevdeskFetch(options: FakeSevdeskOptions): { readonly fetch: typeof fetch; readonly requests: FakeRequest[] } {
  const exported = options.exported ?? syntheticExport();
  const requests: FakeRequest[] = [];
  const base = 'https://my.sevdesk.de/api/v1';
  const fake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    const request: FakeRequest = {
      url: href,
      method: init?.method ?? 'GET',
      redirect: init?.redirect,
      authorized: headers.get('authorization') === options.token,
      headerNames: [...headers.keys()],
      hasBody: init?.body !== undefined && init.body !== null,
    };
    requests.push(request);
    if (!href.startsWith(`${base}/`)) return json({ error: 'not this host' }, 404);
    const url = new URL(href);
    const path = url.pathname.slice('/api/v1'.length);
    init?.signal?.throwIfAborted();
    const overridden = await options.override?.(url, request, requests.length);
    init?.signal?.throwIfAborted();
    if (overridden !== undefined) return overridden;
    if (!request.authorized) return json({ error: { message: 'Unauthorized' } }, 401);
    if (path === '/Tools/bookkeepingSystemVersion') return json({ objects: { version: '2.0' } });
    if (path === '/Contact/Factory/getNextCustomerNumber') return json({ objects: '10001' });
    const download = /^\/Document\/(\d+)\/download$/.exec(path);
    if (download?.[1] !== undefined) {
      const voucherId = String(Number(download[1]) - 900000);
      const name = [...exported.files.keys()].find((file) => file.startsWith(`voucher-${voucherId}.`));
      const bytes = name === undefined ? undefined : exported.files.get(name);
      return json({ objects: bytes === undefined ? { filename: null, content: null } : { filename: 'f', mimetype: 'application/pdf', base64Encoded: true, content: Buffer.from(bytes).toString('base64') } });
    }
    const pdf = /^\/(Invoice|Order|CreditNote)\/(\d+)\/getPdf$/.exec(path);
    if (pdf?.[2] !== undefined) return json({ objects: { filename: 'x.pdf', mimetype: 'application/pdf', base64encoded: true, content: Buffer.from(`%PDF-1.4 fake Zzyzx ${pdf[2]}`).toString('base64') } });
    if (/^\/Invoice\/\d+\/getIsPartiallyPaid$/.test(path)) return json({ objects: false });
    if (path === '/SevClient') {
      const record = options.sevClient === undefined ? (exported.sevClient ?? SYNTHETIC_SEV_CLIENT) : options.sevClient;
      return record === null ? json({ error: 'not found' }, 404) : json({ total: '1', objects: [record] });
    }
    const resource = FAKE_ENDPOINTS[path];
    if (resource === undefined && !FAKE_DOCUMENTED_EMPTY.has(path)) return json({ error: 'not found' }, 404);
    let rows: unknown[] = resource === undefined ? [] : exported.resources[resource];
    // a filtered list of positions: by the parent
    for (const key of ['invoice', 'voucher', 'order', 'creditNote']) {
      const parent = url.searchParams.get(`${key}[id]`);
      if (parent !== null) rows = rows.filter((row) => (row as Record<string, { id?: unknown }>)[key]?.id === parent);
    }
    const limit = Number(url.searchParams.get('limit') ?? 1000);
    const offset = Number(url.searchParams.get('offset') ?? 0);
    return json({ total: String(rows.length), objects: rows.slice(offset, offset + limit) });
  };
  return { fetch: fake as typeof fetch, requests };
}
