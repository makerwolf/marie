/**
 * The plan of a booking file (ADR-0080): the posted entries of a period, turned into the import format of the advisor's program by the country module, with the
 * documents that go with them and a list of everything the person has to look at. Nothing is left out silently.
 */
import {
  BOOKING_FILE_STORE,
  DomainError,
  HANDOVER_READER,
  type AccountAssignment,
  type BookingFileRun,
  type CountryRegistry,
  type HandlerContext,
  type HandoverEntry,
  type HandoverFile,
  type HandoverRange,
} from '@marie/core';
import type { BookingFileEntry, BookingFileProgram, BookingFileSkipReason } from '@marie/country-api';
import { FILE_STORE, storageKeyFor } from '@marie/files';
import { BANK_ACCOUNT_STORE, csvText, LEDGER_STORE, type Account } from '@marie/ledger';
import { localeOf, PathNamer, renderCsv, safeName, type HandoverLocale } from '../handover/csv.js';
import type { PlanEntry } from '../handover/plan.js';

export interface BookingFileOptions {
  /** Leave out the entries an earlier file of this organization held. */
  readonly onlyNew: boolean;
  /** Take the entries of the asset register (depreciation, disposals) too. */
  readonly withAssets: boolean;
}

export type BookingFileNote = 'tax_month_differs' | 'more_documents' | 'no_document';

export interface BookingFileRemark {
  readonly number: number;
  readonly date: string;
  readonly text: string;
  readonly code: BookingFileSkipReason | BookingFileNote;
}

export interface OpenAssignment {
  readonly accountId: string;
  readonly taxCode: string | null;
  readonly lines: number;
}

export interface BookingFilePlan {
  readonly program: BookingFileProgram;
  readonly locale: HandoverLocale;
  readonly files: readonly PlanEntry[];
  /** Entries in the file. */
  readonly written: number;
  readonly documents: { readonly count: number; readonly bytes: number };
  /** Left out because an earlier file held them. */
  readonly before: number;
  /** Left out because the person does not want the entries of the asset register. */
  readonly assets: number;
  /** Not in the file: to be booked by hand. */
  readonly skipped: readonly BookingFileRemark[];
  /** In the file, but worth a look. */
  readonly remarks: readonly BookingFileRemark[];
  readonly openAssignments: readonly OpenAssignment[];
  readonly lastEntryNumber: number;
}

export const isAssetEntry = (entry: Pick<HandoverEntry, 'sourceType'>): boolean => entry.sourceType === 'fixed_asset';

/** Whether a file made before held the entry. */
export const heldBefore = (entry: Pick<HandoverEntry, 'entryDate' | 'sequenceNo' | 'sourceType'>, runs: readonly BookingFileRun[]): boolean =>
  runs.some((run) => run.from <= entry.entryDate && entry.entryDate <= run.to && entry.sequenceNo <= run.lastEntryNumber && (run.withAssets || !isAssetEntry(entry)));

/** The number for a line: the assignment for its tax code goes before the one of the account. A number the chart does not have (any more) does not count. */
export function numberResolver(assignments: readonly AccountAssignment[], numbers: ReadonlySet<number>): (accountId: string, taxCode: string | null) => number | null {
  const byKey = new Map(assignments.filter(({ number }) => numbers.has(number)).map((row) => [`${row.accountId}|${row.taxCode ?? ''}`, row.number]));
  return (accountId, taxCode) => (taxCode === null ? undefined : byKey.get(`${accountId}|${taxCode}`)) ?? byKey.get(`${accountId}|`) ?? null;
}

/** The programs the country of the organization knows. */
export async function programsOf(context: HandlerContext, countries: CountryRegistry): Promise<readonly BookingFileProgram[]> {
  const { country } = await context.tx.get(HANDOVER_READER).organization();
  return countries.get(country).bookingFiles?.programs() ?? [];
}

const ascii = (name: string): string => name.replace(/ß/gu, 'ss').replace(/ä/gu, 'ae').replace(/ö/gu, 'oe').replace(/ü/gu, 'ue').replace(/Ä/gu, 'Ae').replace(/Ö/gu, 'Oe').replace(/Ü/gu, 'Ue').normalize('NFKD').replace(/[^\x20-\x7e]/gu, '').replace(/;/gu, '_');

const VAT_ROLES = new Set(['vat_payable', 'vat_input']);

const REASONS: Readonly<Record<BookingFileRemark['code'], readonly [string, string]>> = {
  opening_entry: ['Eröffnungsbuchung: Die Kanzlei hat eigene Eröffnungssalden.', 'Opening entry: the office has opening balances of its own.'],
  owed_tax_before_payment: ['Geschuldete Umsatzsteuer, die vor der Zahlung gebucht wurde.', 'Tax owed as the recipient, booked before the payment.'],
  tax_code_not_supported: ['Für diesen Steuerfall gibt es keinen gesicherten Steuerschlüssel.', 'There is no tax key known to be right for this case.'],
  tax_does_not_add_up: ['Die Steuer der Zeilen stimmt nicht mit den Steuerkonten überein (zum Beispiel geschuldete Steuer ohne Vorsteuerabzug).', 'The tax of the lines does not match the tax accounts (for example owed tax without deduction).'],
  vat_id_missing: ['Beim Kunden fehlt die UID-Nummer.', 'The customer has no VAT ID.'],
  same_account: ['Beide Seiten der Buchung sind derselben Kontonummer zugeordnet.', 'Both sides of the entry are assigned to the same account number.'],
  no_counter_line: ['Die Buchung hat keine Gegenzeile ohne Steuer.', 'The entry has no counter line without tax.'],
  tax_month_differs: ['Die Steuer gehört in einen anderen Monat als das Buchungsdatum.', 'The tax belongs to another month than the date of the entry.'],
  more_documents: ['Es gibt weitere Dateien; an der Buchung hängt nur die erste.', 'There are more files; only the first one is attached to the entry.'],
  no_document: ['Zu dieser Buchung gibt es keine Datei.', 'There is no file for this entry.'],
};

function readme(program: BookingFileProgram, locale: HandoverLocale, range: HandoverRange, plan: { written: number; skipped: number }): string {
  const de = [
    `Buchungen für ${program.name}, ${range.from} bis ${range.to}`,
    '',
    `${program.fileName}: ${plan.written} Buchungen im Importformat "Buchungen (Euro-Version)".`,
    `${program.documentFolder}: die Belege und Rechnungen dazu.`,
    `pruefen.csv: ${plan.skipped} Buchungen, die NICHT in der Datei sind und von Hand gebucht werden müssen, und Hinweise zu anderen.`,
    '',
    'So wird importiert:',
    '1. Dieses Archiv ganz entpacken. Die Buchungsdatei und der Ordner mit den Belegen müssen nebeneinander liegen.',
    `2. In ${program.name} die Buchhaltung des Klienten sichern.`,
    '3. Den Datenimport "Buchungen" öffnen, die Datei wählen und zuerst einen Probelauf machen.',
    '4. Erst dann importieren, mit der Option "Buchungsdatei nach Übernahme löschen", damit nichts doppelt gebucht wird.',
    '',
    'Die Belege hängen nur dann an den Buchungen, wenn die Kanzlei das Modul Belegverarbeitung hat.',
    `Dieses Format wurde nach der Beschreibung des Herstellers gebaut und noch von keinem ${program.name} eingelesen.`,
  ];
  const en = [
    `Entries for ${program.name}, ${range.from} to ${range.to}`,
    '',
    `${program.fileName}: ${plan.written} entries in the import format "Buchungen (Euro-Version)".`,
    `${program.documentFolder}: the receipts and invoices that go with them.`,
    `check.csv: ${plan.skipped} entries that are NOT in the file and have to be booked by hand, and remarks about others.`,
    '',
    'How to import:',
    '1. Unpack this archive completely. The booking file and the folder with the documents must lie side by side.',
    `2. In ${program.name}, back up the books of the client.`,
    '3. Open the import "Buchungen", choose the file and make a trial run ("Probelauf") first.',
    '4. Only then import, with the option "Buchungsdatei nach Übernahme löschen", so that nothing is booked twice.',
    '',
    'The documents are attached to the entries only if the office has the module "Belegverarbeitung".',
    `This format was built from the maker's description and has not been read by any ${program.name} yet.`,
  ];
  return `${(locale === 'de' ? de : en).join('\r\n')}\r\n`;
}

export async function buildBookingFile(context: HandlerContext, countries: CountryRegistry, range: HandoverRange, options: BookingFileOptions): Promise<BookingFilePlan> {
  const store = context.tx.get(BOOKING_FILE_STORE);
  const reader = context.tx.get(HANDOVER_READER);
  const chart = await store.chart();
  if (chart === undefined) throw new DomainError('advisor_chart_missing', 'There is no chart of accounts of the tax advisor yet. Upload it first.');
  const program = (await programsOf(context, countries)).find((candidate) => candidate.key === chart.program);
  if (program === undefined) throw new DomainError('booking_file_program_unknown', `There is no booking file for the program "${chart.program}".`);

  const organization = await reader.organization();
  const locale = localeOf(organization.locale);
  const [last, all, runs, assignments, chartAccounts, accountList, receipts, invoices] = [
    await store.lastEntryNumber(),
    await reader.entries(range),
    await store.runs(),
    await store.assignments(),
    await store.chartAccounts(),
    await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false }),
    await reader.receipts(range),
    await reader.invoices(range),
  ];
  const wanted = options.withAssets ? all : all.filter((entry) => !isAssetEntry(entry));
  const entries = options.onlyNew ? wanted.filter((entry) => !heldBefore(entry, runs)) : wanted;
  const accounts = new Map(accountList.map((account) => [account.id, account]));
  const receiptOf = new Map(receipts.map((receipt) => [receipt.id, receipt]));
  const invoiceOf = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  // Every bank account of the organization has a ledger account of its own; only one of them carries the system role.
  const bankIds = new Set([...(await context.tx.get(BANK_ACCOUNT_STORE).list()).map((bank) => bank.ledgerAccountId), ...accountList.filter((account) => account.systemRole === 'bank').map((account) => account.id)]);
  const resolve = numberResolver(assignments, new Set(chartAccounts.map((account) => account.number)));

  const namer = new PathNamer();
  const placed = new Map<string, { readonly path: string; readonly name: string; readonly file: HandoverFile }>();
  const place = (entry: HandoverEntry, file: HandoverFile): string => {
    const before = placed.get(file.fileId);
    if (before !== undefined) return before.name;
    const path = namer.unique(program.documentFolder, safeName(ascii(`${entry.sequenceNo}_${file.name}`), 100));
    const name = path.slice(program.documentFolder.length + 1);
    placed.set(file.fileId, { path, name, file });
    return name;
  };

  const remarks: BookingFileRemark[] = [];
  const documentsOf = new Map<number, readonly HandoverFile[]>();
  const prepared = entries.map((entry): BookingFileEntry => {
    const receiptIds = new Set(entry.lines.flatMap((line) => (line.receiptId === null ? [] : [line.receiptId])));
    const invoiceIds = new Set(entry.lines.flatMap((line) => (line.documentId === null ? [] : [line.documentId])));
    if (entry.sourceType === 'receipt' && entry.sourceId !== null) receiptIds.add(entry.sourceId);
    if (entry.sourceType === 'document' && entry.sourceId !== null) invoiceIds.add(entry.sourceId);
    const ownReceipts = [...receiptIds].flatMap((id) => receiptOf.get(id) ?? []);
    const ownInvoices = [...invoiceIds].flatMap((id) => invoiceOf.get(id) ?? []);
    const files = [
      ...ownReceipts.flatMap((receipt) => receipt.files),
      // Of an invoice only the newest PDF: the e-invoice next to it says the same.
      ...ownInvoices.flatMap((invoice) => invoice.files.filter((file) => file.role === 'pdf').sort((a, b) => (b.revision ?? 0) - (a.revision ?? 0)).slice(0, 1)),
    ];
    documentsOf.set(entry.sequenceNo, files);
    const numbers = [...ownReceipts.map((receipt) => receipt.number), ...ownInvoices.map((invoice) => invoice.number)].filter((number) => number !== null);
    const vatIds = new Set(ownInvoices.map((invoice) => invoice.contactVatId).filter((vatId) => vatId !== null));
    const accountOf = (id: string): Account | undefined => accounts.get(id);
    const moneyLine = entry.lines.map((line) => accountOf(line.accountId)).find((account) => account !== undefined && (account.systemRole === 'cash' || bankIds.has(account.id)));
    return {
      number: entry.sequenceNo,
      date: entry.entryDate,
      text: entry.description,
      reference: numbers.length === 1 ? (numbers[0] as string) : null,
      money: moneyLine === undefined ? null : moneyLine.systemRole === 'cash' ? 'cash' : 'bank',
      opening: entry.sourceType === 'opening',
      partnerVatId: vatIds.size === 1 ? ([...vatIds][0] as string) : null,
      documentName: files[0] === undefined ? null : place(entry, files[0]),
      lines: entry.lines.map((line) => {
        const account = accountOf(line.accountId);
        return {
          accountNumber: resolve(line.accountId, line.taxCode),
          role: VAT_ROLES.has(account?.systemRole ?? '') ? 'vat' : account?.systemRole === 'cash' || bankIds.has(line.accountId) ? 'money' : 'other',
          side: account?.kind === 'income' ? 'output' : 'input',
          amount: line.amount,
          tax: line.taxCode === null ? null : { codeKey: line.taxCode, base: line.taxBase ?? 0, amount: line.taxAmount ?? 0 },
        };
      }),
    };
  });

  const result = program.build(prepared);
  const entryOf = new Map(entries.map((entry) => [entry.sequenceNo, entry]));
  const remark = (number: number, code: BookingFileRemark['code']): BookingFileRemark => {
    const entry = entryOf.get(number) as HandoverEntry;
    return { number, date: entry.entryDate, text: entry.description, code };
  };
  const skipped = result.skipped.map(({ number, reason }) => remark(number, reason));
  for (const number of result.written) {
    const entry = entryOf.get(number) as HandoverEntry;
    if (entry.lines.some((line) => (line.taxAmount ?? 0) !== 0 && line.taxPointDate !== null && line.taxPointDate.slice(0, 7) !== entry.entryDate.slice(0, 7))) remarks.push(remark(number, 'tax_month_differs'));
    const files = documentsOf.get(number) ?? [];
    // The further files come along in the folder; nothing in the booking file points to them.
    if (files.length > 1) {
      remarks.push(remark(number, 'more_documents'));
      for (const file of files.slice(1)) place(entry, file);
    }
    if (files.length === 0 && (entry.sourceType === 'receipt' || entry.sourceType === 'document')) remarks.push(remark(number, 'no_document'));
  }
  // The files of an entry that is booked by hand are needed just as much.
  for (const { number } of skipped) for (const file of documentsOf.get(number) ?? []) place(entryOf.get(number) as HandoverEntry, file);

  const open = new Map<string, { accountId: string; taxCode: string | null; lines: number }>();
  for (const { number, line } of result.unassigned) {
    const found = entryOf.get(number)?.lines[line];
    if (found === undefined) continue;
    const row = open.get(`${found.accountId}|${found.taxCode ?? ''}`) ?? { accountId: found.accountId, taxCode: found.taxCode, lines: 0 };
    row.lines += 1;
    open.set(`${found.accountId}|${found.taxCode ?? ''}`, row);
  }

  const files = context.tx.get(FILE_STORE);
  const missing: string[] = [];
  for (const { path, file } of placed.values()) if (!(await files.exists(context.organizationId, storageKeyFor(file.sha256)))) missing.push(path);
  if (missing.length > 0) throw new DomainError('handover_file_missing', `${missing.length} stored file(s) are missing from the file store: ${missing.slice(0, 5).join(', ')}.`);

  const pick = locale === 'de' ? 0 : 1;
  const list = renderCsv([
    [['Buchungsnummer', 'Entry number'], ['Datum', 'Date'], ['Buchungstext', 'Description'], ['In der Datei', 'In the file'], ['Grund', 'Reason'], ['Dateien', 'Files']].map((heading) => heading[pick] as string),
    ...[...skipped.map((row) => ({ row, inFile: false })), ...remarks.map((row) => ({ row, inFile: true }))]
      .sort((a, b) => a.row.number - b.row.number)
      .map(({ row, inFile }) => [
        String(row.number),
        row.date,
        csvText(row.text),
        (inFile ? ['ja', 'yes'] : ['NEIN', 'NO'])[pick] as string,
        REASONS[row.code][pick],
        (documentsOf.get(row.number) ?? []).flatMap((file) => placed.get(file.fileId)?.path ?? []).join(' | '),
      ]),
  ]);
  const encoder = new TextEncoder();
  const documents = [...placed.values()].map(({ path, file }): PlanEntry => ({ kind: 'stored', path, fileId: file.fileId, size: file.size, sha256: file.sha256 }));
  return {
    program,
    locale,
    files: [
      { kind: 'bytes', path: locale === 'de' ? 'LIESMICH.txt' : 'README.txt', bytes: encoder.encode(readme(program, locale, range, { written: result.written.length, skipped: skipped.length })), compress: true },
      { kind: 'bytes', path: program.fileName, bytes: result.content, compress: true },
      { kind: 'bytes', path: locale === 'de' ? 'pruefen.csv' : 'check.csv', bytes: encoder.encode(list), compress: true },
      ...documents,
    ],
    written: result.written.length,
    documents: { count: placed.size, bytes: [...placed.values()].reduce((total, { file }) => total + file.size, 0) },
    before: wanted.length - entries.length,
    assets: all.length - wanted.length,
    skipped,
    remarks,
    openAssignments: [...open.values()],
    lastEntryNumber: all.reduce((highest, entry) => Math.max(highest, entry.sequenceNo), last),
  };
}
