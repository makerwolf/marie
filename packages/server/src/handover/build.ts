/**
 * The tables of the handover package (ADR-0048 section 7) as CSV text, built from plain data: no database, no clock. German headers and words for a
 * German organization, English otherwise; the conventions are those of the asset register export (UTF-8 with a byte order mark, semicolon, CRLF,
 * decimal comma in German and dot in English, ISO dates). A text of a person or an import goes through `csvText`.
 */
import type { HandoverAccountTotal, HandoverEntry, HandoverInquiryPost, HandoverInvoice, HandoverOpenInvoice, HandoverOpenReceipt, HandoverReceipt } from '@marie/core';
import { csvText, type Account, type PrivateRow } from '@marie/ledger';
import { amount, renderCsv, type HandoverLocale } from './csv.js';

export interface VatReturnData {
  readonly formKey: string;
  readonly formVersion: string;
  readonly from: string;
  readonly to: string;
  readonly status: string;
  readonly origin: 'marie' | 'external';
  readonly submittedOn: string | null;
  readonly lines: readonly { readonly key: string; readonly label: string; readonly amount: number }[];
}

export interface AssetYearData {
  readonly year: number;
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

/** The archive paths of the files of things, by the id of the receipt or invoice. */
export interface PathIndex {
  readonly receipt: ReadonlyMap<string, readonly string[]>;
  readonly invoice: ReadonlyMap<string, readonly string[]>;
}

const pick = (locale: HandoverLocale, de: string, en: string): string => (locale === 'de' ? de : en);

const KIND_WORDS: Record<string, readonly [string, string]> = {
  asset: ['Aktiva', 'Asset'],
  liability: ['Passiva', 'Liability'],
  equity: ['Eigenkapital', 'Equity'],
  income: ['Ertrag', 'Income'],
  expense: ['Aufwand', 'Expense'],
};

const SOURCE_WORDS: Record<string, readonly [string, string]> = {
  manual: ['Manuell', 'Manual'],
  allocation: ['Zahlungszuordnung', 'Payment allocation'],
  receipt: ['Beleg', 'Receipt'],
  document: ['Rechnung', 'Invoice'],
  fixed_asset: ['Anlage', 'Asset'],
  opening: ['Eröffnung', 'Opening'],
  import: ['Import', 'Import'],
};

export const sourceWord = (type: string, locale: HandoverLocale): string => {
  const words = SOURCE_WORDS[type];
  return words === undefined ? type : locale === 'de' ? words[0] : words[1];
};

const RECEIPT_STATUS: Record<string, readonly [string, string]> = {
  needs_review: ['in Prüfung', 'in review'],
  ready: ['bereit', 'ready'],
  booked: ['gebucht', 'booked'],
  imported: ['übernommen', 'imported'],
};
const INVOICE_STATUS: Record<string, readonly [string, string]> = {
  issued: ['gestellt', 'issued'],
  partly_paid: ['teilweise bezahlt', 'partly paid'],
  paid: ['bezahlt', 'paid'],
  cancelled: ['storniert', 'cancelled'],
  reopened: ['wieder geöffnet', 'reopened'],
  settled: ['verrechnet', 'settled'],
};
const INVOICE_TYPE: Record<string, readonly [string, string]> = {
  invoice: ['Rechnung', 'Invoice'],
  deposit_invoice: ['Anzahlungsrechnung', 'Advance invoice'],
  final_invoice: ['Schlussrechnung', 'Final invoice'],
  credit_note: ['Gutschrift', 'Credit note'],
  cancellation: ['Stornorechnung', 'Cancellation'],
};
const RECEIPT_KIND: Record<string, readonly [string, string]> = {
  invoice: ['Rechnung', 'Invoice'],
  till_receipt: ['Kassenbon', 'Till receipt'],
  credit_note: ['Gutschrift', 'Credit note'],
  other: ['Sonstiges', 'Other'],
  self_billing: ['Gutschriftsverfahren', 'Self-billing'],
};
const wordOf = (table: Record<string, readonly [string, string]>, key: string, locale: HandoverLocale): string => {
  const words = table[key];
  return words === undefined ? key : locale === 'de' ? words[0] : words[1];
};
const directionWord = (direction: 'expense' | 'income', locale: HandoverLocale): string => (direction === 'expense' ? pick(locale, 'Ausgabe', 'Expense') : pick(locale, 'Einnahme', 'Income'));

export interface JournalInput {
  readonly entries: readonly HandoverEntry[];
  readonly accounts: readonly Account[];
  readonly receipts: readonly HandoverReceipt[];
  readonly invoices: readonly HandoverInvoice[];
  readonly paths: PathIndex;
  readonly locale: HandoverLocale;
}

/** The label of a receipt in lists: its number, else its supplier, else its date. */
export const receiptLabel = (receipt: Pick<HandoverReceipt, 'number' | 'supplierName' | 'issueDate' | 'id'>): string => receipt.number ?? receipt.supplierName ?? receipt.issueDate ?? receipt.id.slice(0, 8);

export function journalCsv(input: JournalInput): string {
  const { locale } = input;
  const accounts = new Map(input.accounts.map((account) => [account.id, account]));
  const receipts = new Map(input.receipts.map((receipt) => [receipt.id, receipt]));
  const invoices = new Map(input.invoices.map((invoice) => [invoice.id, invoice]));
  const rows: string[][] = [
    [
      pick(locale, 'Buchungsnummer', 'Entry number'), pick(locale, 'Datum', 'Date'), pick(locale, 'Buchungstext', 'Description'),
      pick(locale, 'Konto', 'Account'), pick(locale, 'Kontoname', 'Account name'), pick(locale, 'Soll', 'Debit'), pick(locale, 'Haben', 'Credit'),
      pick(locale, 'Währung', 'Currency'), pick(locale, 'Steuercode', 'Tax code'), pick(locale, 'Steuerbetrag', 'Tax amount'),
      pick(locale, 'Ursprungswährung', 'Original currency'), pick(locale, 'Ursprungsbetrag', 'Original amount'),
      pick(locale, 'Herkunft', 'Source'), pick(locale, 'Beleg oder Rechnung', 'Receipt or invoice'),
      pick(locale, 'Storno von', 'Reversal of'), pick(locale, 'Storniert durch', 'Reversed by'), pick(locale, 'Gebucht von', 'Posted by'),
      pick(locale, 'Dokumente', 'Documents'),
    ],
  ];
  for (const entry of input.entries) {
    const receiptIds = new Set<string>();
    const invoiceIds = new Set<string>();
    if (entry.sourceType === 'receipt' && entry.sourceId !== null) receiptIds.add(entry.sourceId);
    if (entry.sourceType === 'document' && entry.sourceId !== null) invoiceIds.add(entry.sourceId);
    for (const line of entry.lines) {
      if (line.receiptId !== null) receiptIds.add(line.receiptId);
      if (line.documentId !== null) invoiceIds.add(line.documentId);
    }
    const refs = [
      ...[...receiptIds].map((id) => {
        const receipt = receipts.get(id);
        return `${pick(locale, 'Beleg', 'Receipt')} ${receipt === undefined ? id.slice(0, 8) : receiptLabel(receipt)}`;
      }),
      ...[...invoiceIds].map((id) => `${pick(locale, 'Rechnung', 'Invoice')} ${invoices.get(id)?.number ?? id.slice(0, 8)}`),
    ];
    const documents = [...new Set([...receiptIds].flatMap((id) => input.paths.receipt.get(id) ?? []).concat([...invoiceIds].flatMap((id) => input.paths.invoice.get(id) ?? [])))];
    for (const line of entry.lines) {
      const account = accounts.get(line.accountId);
      rows.push([
        String(entry.sequenceNo),
        entry.entryDate,
        csvText(entry.description),
        csvText(account?.key ?? ''),
        csvText(account?.name ?? ''),
        line.amount > 0 ? amount(line.amount, locale) : '',
        line.amount < 0 ? amount(-line.amount, locale) : '',
        line.currency,
        line.taxCode ?? '',
        amount(line.taxAmount, locale),
        line.originalCurrency ?? '',
        amount(line.originalAmount, locale),
        sourceWord(entry.sourceType, locale),
        csvText(refs.join(' | ')),
        entry.reversesSequenceNo === null ? '' : String(entry.reversesSequenceNo),
        entry.reversedBySequenceNo === null ? '' : String(entry.reversedBySequenceNo),
        csvText(entry.postedBy),
        documents.join(' | '),
      ]);
    }
  }
  return renderCsv(rows);
}

export function accountsCsv(accounts: readonly Account[], locale: HandoverLocale): string {
  return renderCsv([
    [pick(locale, 'Konto', 'Account'), pick(locale, 'Name', 'Name'), pick(locale, 'Art', 'Type'), pick(locale, 'Aktiv', 'Active')],
    ...[...accounts]
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map((account) => [csvText(account.key), csvText(account.name), wordOf(KIND_WORDS, account.kind, locale), account.active ? pick(locale, 'ja', 'yes') : pick(locale, 'nein', 'no')]),
  ]);
}

/** Per account and currency: the balance before the period, the debit and credit movement in it and the balance at its end (debit positive). */
export function balancesCsv(accounts: readonly Account[], totals: readonly HandoverAccountTotal[], locale: HandoverLocale): string {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const rows = totals
    .filter((total) => total.before !== 0 || total.debit !== 0 || total.credit !== 0)
    .map((total) => ({ account: byId.get(total.accountId), total }))
    .sort((a, b) => ((a.account?.key ?? '') < (b.account?.key ?? '') ? -1 : (a.account?.key ?? '') > (b.account?.key ?? '') ? 1 : a.total.currency < b.total.currency ? -1 : 1));
  return renderCsv([
    [
      pick(locale, 'Konto', 'Account'), pick(locale, 'Kontoname', 'Account name'), pick(locale, 'Währung', 'Currency'),
      pick(locale, 'Saldo zu Beginn', 'Balance at start'), pick(locale, 'Soll', 'Debit'), pick(locale, 'Haben', 'Credit'), pick(locale, 'Saldo am Ende', 'Balance at end'),
    ],
    ...rows.map(({ account, total }) => [
      csvText(account?.key ?? ''),
      csvText(account?.name ?? ''),
      total.currency,
      amount(total.before, locale),
      amount(total.debit, locale),
      amount(total.credit, locale),
      amount(total.before + total.debit - total.credit, locale),
    ]),
  ]);
}

export interface ThingsInput {
  readonly baseCurrency: string;
  readonly locale: HandoverLocale;
  readonly paths: PathIndex;
}

export function receiptsCsv(receipts: readonly HandoverReceipt[], input: ThingsInput): string {
  const { locale } = input;
  const rows: string[][] = [
    [
      pick(locale, 'Nummer', 'Number'), pick(locale, 'Datum', 'Date'), pick(locale, 'Kontakt', 'Contact'), pick(locale, 'Richtung', 'Direction'), pick(locale, 'Art', 'Kind'),
      pick(locale, 'Status', 'Status'), pick(locale, 'Bezahlt am', 'Paid on'), pick(locale, 'Netto', 'Net'), pick(locale, 'Steuer', 'Tax'), pick(locale, 'Brutto', 'Gross'),
      pick(locale, 'Währung', 'Currency'), pick(locale, 'Ursprungswährung', 'Original currency'), pick(locale, 'Ursprungsbetrag netto', 'Original net'),
      pick(locale, 'Ursprungsbetrag Steuer', 'Original tax'), pick(locale, 'Ursprungsbetrag brutto', 'Original gross'),
      pick(locale, 'Buchungsnummern', 'Entry numbers'), pick(locale, 'Dateien', 'Files'),
    ],
  ];
  for (const receipt of receipts) {
    const foreign = receipt.currency !== null && receipt.currency !== input.baseCurrency;
    rows.push([
      csvText(receipt.number ?? ''),
      receipt.issueDate ?? '',
      csvText(receipt.supplierName ?? ''),
      directionWord(receipt.direction, locale),
      wordOf(RECEIPT_KIND, receipt.kind, locale),
      wordOf(RECEIPT_STATUS, receipt.status, locale),
      receipt.paidOn ?? '',
      foreign ? '' : amount(receipt.net, locale),
      foreign ? '' : amount(receipt.tax, locale),
      foreign ? amount(receipt.paidBase, locale) : amount(receipt.gross, locale),
      input.baseCurrency,
      foreign ? (receipt.currency ?? '') : '',
      foreign ? amount(receipt.net, locale) : '',
      foreign ? amount(receipt.tax, locale) : '',
      foreign ? amount(receipt.gross, locale) : '',
      receipt.entryNumbers.join(' | '),
      (input.paths.receipt.get(receipt.id) ?? []).map((path, index) => path + pagesNote(receipt.files[index]?.pages, locale)).join(' | '),
    ]);
  }
  return renderCsv(rows);
}

/** " (Seiten 3-4)": the pages of a file that one receipt holds of it (ADR-0066); nothing for the whole file. */
function pagesNote(pages: { readonly from: number; readonly to: number } | null | undefined, locale: HandoverLocale): string {
  if (pages === null || pages === undefined) return '';
  const range = pages.from === pages.to ? String(pages.from) : `${pages.from}-${pages.to}`;
  return pages.from === pages.to ? ` (${pick(locale, 'Seite', 'page')} ${range})` : ` (${pick(locale, 'Seiten', 'pages')} ${range})`;
}

export function invoicesCsv(invoices: readonly HandoverInvoice[], input: ThingsInput): string {
  const { locale } = input;
  const rows: string[][] = [
    [
      pick(locale, 'Nummer', 'Number'), pick(locale, 'Art', 'Type'), pick(locale, 'Datum', 'Date'), pick(locale, 'Kontakt', 'Contact'), pick(locale, 'Status', 'Status'),
      pick(locale, 'Bezahlt am', 'Paid on'), pick(locale, 'Netto', 'Net'), pick(locale, 'Steuer', 'Tax'), pick(locale, 'Brutto', 'Gross'), pick(locale, 'Bezahlt', 'Paid'),
      pick(locale, 'Währung', 'Currency'), pick(locale, 'Ursprungswährung', 'Original currency'), pick(locale, 'Ursprungsbetrag netto', 'Original net'),
      pick(locale, 'Ursprungsbetrag Steuer', 'Original tax'), pick(locale, 'Ursprungsbetrag brutto', 'Original gross'),
      pick(locale, 'Buchungsnummern', 'Entry numbers'), pick(locale, 'Dateien', 'Files'), pick(locale, 'Abgezogen', 'Deducted'),
    ],
  ];
  for (const invoice of invoices) {
    const foreign = invoice.currency !== input.baseCurrency;
    rows.push([
      csvText(invoice.number),
      wordOf(INVOICE_TYPE, invoice.type, locale),
      invoice.issueDate,
      csvText(invoice.contactName ?? ''),
      wordOf(INVOICE_STATUS, invoice.status, locale),
      invoice.paidOn ?? '',
      foreign ? '' : amount(invoice.net, locale),
      foreign ? '' : amount(invoice.tax, locale),
      foreign ? '' : amount(invoice.gross, locale),
      foreign ? '' : amount(invoice.paid, locale),
      input.baseCurrency,
      foreign ? invoice.currency : '',
      foreign ? amount(invoice.net, locale) : '',
      foreign ? amount(invoice.tax, locale) : '',
      foreign ? amount(invoice.gross, locale) : '',
      invoice.entryNumbers.join(' | '),
      (input.paths.invoice.get(invoice.id) ?? []).join(' | '),
      // What is deducted is counted in the document's own currency (it reduces the gross), so like the
      // other base columns it stays blank for a foreign invoice.
      foreign ? '' : amount(invoice.deducted, locale),
    ]);
  }
  return renderCsv(rows);
}

export function openItemsCsv(receipts: readonly HandoverOpenReceipt[], invoices: readonly HandoverOpenInvoice[], locale: HandoverLocale): string {
  const rows: string[][] = [
    [
      pick(locale, 'Art', 'Kind'), pick(locale, 'Nummer', 'Number'), pick(locale, 'Datum', 'Date'), pick(locale, 'Fällig am', 'Due on'), pick(locale, 'Kontakt', 'Contact'),
      pick(locale, 'Richtung', 'Direction'), pick(locale, 'Status', 'Status'), pick(locale, 'Währung', 'Currency'), pick(locale, 'Brutto', 'Gross'),
      pick(locale, 'Bezahlt', 'Paid'), pick(locale, 'Offen', 'Open'), pick(locale, 'Abgezogen', 'Deducted'),
    ],
  ];
  for (const invoice of invoices) {
    rows.push([
      wordOf(INVOICE_TYPE, invoice.type, locale),
      csvText(invoice.number),
      invoice.issueDate,
      invoice.dueDate ?? '',
      csvText(invoice.contactName ?? ''),
      directionWord('income', locale),
      wordOf(INVOICE_STATUS, invoice.status, locale),
      invoice.currency,
      amount(invoice.gross, locale),
      amount(invoice.paid, locale),
      amount(invoice.gross - invoice.paid - invoice.deducted, locale),
      amount(invoice.deducted, locale),
    ]);
  }
  for (const receipt of receipts) {
    rows.push([
      pick(locale, 'Beleg', 'Receipt'),
      csvText(receipt.number ?? ''),
      receipt.issueDate ?? '',
      receipt.dueDate ?? '',
      csvText(receipt.supplierName ?? ''),
      directionWord(receipt.direction, locale),
      wordOf(RECEIPT_STATUS, receipt.status, locale),
      receipt.currency ?? '',
      amount(receipt.gross, locale),
      amount(0, locale),
      amount(receipt.gross, locale),
      amount(0, locale),
    ]);
  }
  return renderCsv(rows);
}

export function vatReturnsCsv(returns: readonly VatReturnData[], locale: HandoverLocale): string {
  const rows: string[][] = [
    [
      pick(locale, 'Formular', 'Form'), pick(locale, 'Version', 'Version'), pick(locale, 'Zeitraum von', 'Period from'), pick(locale, 'Zeitraum bis', 'Period to'),
      pick(locale, 'Status', 'Status'), pick(locale, 'Eingereicht am', 'Submitted on'), pick(locale, 'Herkunft', 'Origin'),
      pick(locale, 'Kennzahl', 'Line'), pick(locale, 'Bezeichnung', 'Label'), pick(locale, 'Betrag', 'Amount'),
    ],
  ];
  const status: Record<string, readonly [string, string]> = {
    prepared: ['vorbereitet', 'prepared'],
    submitted: ['eingereicht', 'submitted'],
    superseded: ['ersetzt', 'superseded'],
  };
  for (const ret of returns) {
    const head = [
      ret.formKey, ret.formVersion, ret.from, ret.to, wordOf(status, ret.status, locale), ret.submittedOn ?? '',
      ret.origin === 'external' ? pick(locale, 'extern eingereicht', 'filed elsewhere') : 'MARIE',
    ];
    if (ret.lines.length === 0) rows.push([...head, '', '', '']);
    for (const line of ret.lines) rows.push([...head, csvText(line.key), csvText(line.label), amount(line.amount, locale)]);
  }
  return renderCsv(rows);
}

export function assetsCsv(years: readonly AssetYearData[], locale: HandoverLocale): string {
  const header = years[0]?.header ?? [];
  return renderCsv([
    [pick(locale, 'Jahr', 'Year'), ...(header.length > 0 ? header : [])],
    ...years.flatMap((year) => year.rows.map((row) => [String(year.year), ...row])),
  ]);
}

export interface PrivateInput {
  readonly rows: readonly PrivateRow[];
  readonly entries: ReadonlyMap<string, { readonly sequenceNo: number }>;
  readonly receipts: ReadonlyMap<string, string>;
  readonly invoices: ReadonlyMap<string, string>;
  readonly locale: HandoverLocale;
}

export function privateCsv(input: PrivateInput): string {
  const { locale } = input;
  const kinds: Record<string, readonly [string, string]> = {
    withdrawal: ['Entnahme', 'Withdrawal'],
    deposit: ['Einlage', 'Deposit'],
    income_tax: ['Einkommensteuer', 'Income tax'],
    paid_receipt: ['Privat bezahlter Beleg', 'Receipt paid privately'],
    private_share: ['Privatanteil eines Belegs', 'Private share of a receipt'],
  };
  const purposes: Record<string, readonly [string, string]> = {
    income_tax: ['Einkommensteuer', 'Income tax'],
    income_tax_charges: ['Nebengebühren', 'Ancillary charges'],
  };
  return renderCsv([
    [
      pick(locale, 'Buchungsnummer', 'Entry number'), pick(locale, 'Datum', 'Date'), pick(locale, 'Buchungstext', 'Description'), pick(locale, 'Art', 'Kind'),
      pick(locale, 'Zweck', 'Purpose'), pick(locale, 'Betrag', 'Amount'), pick(locale, 'Währung', 'Currency'), pick(locale, 'Beleg oder Rechnung', 'Receipt or invoice'),
    ],
    ...input.rows.map((row) => [
      String(input.entries.get(row.entryId)?.sequenceNo ?? ''),
      row.entryDate,
      csvText(row.description),
      wordOf(kinds, row.kind, locale),
      row.purpose === null ? '' : wordOf(purposes, row.purpose, locale),
      amount(row.amount, locale),
      row.currency,
      csvText(
        row.receiptId !== null
          ? `${pick(locale, 'Beleg', 'Receipt')} ${input.receipts.get(row.receiptId) ?? row.receiptId.slice(0, 8)}`
          : row.documentId !== null
            ? `${pick(locale, 'Rechnung', 'Invoice')} ${input.invoices.get(row.documentId) ?? row.documentId.slice(0, 8)}`
            : '',
      ),
    ]),
  ]);
}

export function inquiriesCsv(posts: readonly HandoverInquiryPost[], locale: HandoverLocale): string {
  const subjects: Record<string, readonly [string, string]> = {
    receipt: ['Beleg', 'Receipt'],
    invoice: ['Rechnung', 'Invoice'],
    estimate: ['Angebot', 'Estimate'],
    journal_entry: ['Buchung', 'Entry'],
    bank_transaction: ['Bankumsatz', 'Bank transaction'],
    asset: ['Anlage', 'Asset'],
    vat_return: ['Umsatzsteuer', 'VAT return'],
  };
  const states: Record<string, readonly [string, string]> = { open: ['offen', 'open'], answered: ['beantwortet', 'answered'], done: ['erledigt', 'done'] };
  const sides: Record<string, readonly [string, string]> = { organization: ['Unternehmen', 'Organization'], advisor: ['Steuerberatung', 'Tax advisor'] };
  return renderCsv([
    [
      pick(locale, 'Rückfrage', 'Inquiry'), pick(locale, 'Gegenstand', 'Subject'), pick(locale, 'Status', 'State'), pick(locale, 'Autor', 'Author'),
      pick(locale, 'Seite', 'Side'), pick(locale, 'Zeitpunkt', 'Time'), pick(locale, 'Text', 'Text'),
    ],
    ...posts.map((post) => [
      post.inquiryId,
      csvText(post.subjectKind === null ? pick(locale, 'allgemein', 'general') : `${wordOf(subjects, post.subjectKind, locale)}${post.subjectLabel === null ? '' : ` ${post.subjectLabel}`}`),
      wordOf(states, post.state, locale),
      csvText(post.authorName),
      wordOf(sides, post.side, locale),
      post.sentAt,
      csvText(post.text),
    ]),
  ]);
}

export interface DocumentRow {
  readonly path: string;
  readonly kind: 'receipt' | 'invoice_pdf' | 'invoice_structured' | 'bank_statement';
  readonly number: string;
  readonly entryNumbers: readonly number[];
}

export function documentsCsv(documents: readonly DocumentRow[], locale: HandoverLocale): string {
  const kinds: Record<string, readonly [string, string]> = {
    receipt: ['Beleg', 'Receipt'],
    invoice_pdf: ['Rechnung (PDF)', 'Invoice (PDF)'],
    invoice_structured: ['Rechnung (E-Rechnung)', 'Invoice (e-invoice)'],
    bank_statement: ['Kontoauszug', 'Bank statement'],
  };
  return renderCsv([
    [pick(locale, 'Pfad', 'Path'), pick(locale, 'Art', 'Kind'), pick(locale, 'Nummer', 'Number'), pick(locale, 'Buchungsnummern', 'Entry numbers')],
    ...documents.map((document) => [document.path, wordOf(kinds, document.kind, locale), csvText(document.number), document.entryNumbers.join(' | ')]),
  ]);
}

export interface ContentRow {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

export function contentsCsv(files: readonly ContentRow[], locale: HandoverLocale): string {
  return renderCsv([
    [pick(locale, 'Pfad', 'Path'), pick(locale, 'Größe in Bytes', 'Size in bytes'), 'SHA-256'],
    ...files.map((file) => [file.path, String(file.size), file.sha256]),
  ]);
}
