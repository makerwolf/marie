/**
 * The plan of a handover package (ADR-0048 section 7): everything the archive will hold, worked out inside one unit of work. The tables are
 * built as text (held in memory: a year of a small business is some megabytes at most); the stored documents are only listed, with the size and the
 * SHA-256 the database knows, and are read and written one after the other when the archive streams.
 *
 * A thing that cannot be read fails the whole plan (nothing is left out silently). Only the notes of the preview are best effort.
 */
import { DomainError, HANDOVER_READER, type CommandRegistry, type CountryRegistry, type HandlerContext, type HandoverFile, type HandoverRange } from '@marie/core';
import { FILE_STORE, storageKeyFor } from '@marie/files';
import { LEDGER_STORE, privateAccountIds, privateRowOf, registerFileName, registerTable, unpostedDepreciation } from '@marie/ledger';
import { createHash } from 'node:crypto';
import {
  accountsCsv,
  assetsCsv,
  balancesCsv,
  contentsCsv,
  documentsCsv,
  inquiriesCsv,
  invoicesCsv,
  journalCsv,
  openItemsCsv,
  privateCsv,
  receiptLabel,
  receiptsCsv,
  vatReturnsCsv,
  type AssetYearData,
  type DocumentRow,
  type PathIndex,
  type VatReturnData,
} from './build.js';
import { localeOf, PathNamer, safeName, type HandoverLocale } from './csv.js';
import { readmeName, readmeText, type HandoverCounts } from './readme.js';

export const MAX_HANDOVER_YEARS = 10;

export interface HandoverNote {
  readonly code: string;
  readonly count: number;
}

export type PlanEntry =
  | { readonly kind: 'bytes'; readonly path: string; readonly bytes: Uint8Array; readonly compress: boolean }
  | { readonly kind: 'stored'; readonly path: string; readonly fileId: string; readonly size: number; readonly sha256: string };

export interface HandoverPlan {
  readonly range: HandoverRange;
  readonly locale: HandoverLocale;
  readonly entries: readonly PlanEntry[];
  readonly counts: HandoverCounts;
  readonly documents: { readonly count: number; readonly bytes: number };
  readonly notes: readonly HandoverNote[];
  /** The files made by MARIE (not the document files) with one sentence each, as the README lists them. */
  readonly fileList: readonly { readonly path: string; readonly description: string }[];
}

export interface PlanDeps {
  readonly registry: CommandRegistry;
  readonly countries: CountryRegistry;
  /** The version of the program, when known. */
  readonly version?: string | null | undefined;
}

const encoder = new TextEncoder();
const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The names of the files of the package, German for a German organization. */
export function namesOf(locale: HandoverLocale): {
  readonly contents: string;
  readonly journal: string;
  readonly accounts: string;
  readonly balances: string;
  readonly receipts: string;
  readonly invoices: string;
  readonly openItems: string;
  readonly vat: string;
  readonly assets: string;
  readonly private: string;
  readonly inquiries: string;
  readonly documents: string;
  readonly folders: readonly [string, string, string];
} {
  return locale === 'de'
    ? {
        contents: 'inhalt.csv', journal: 'journal.csv', accounts: 'konten.csv', balances: 'salden.csv', receipts: 'belege.csv', invoices: 'rechnungen.csv',
        openItems: 'offene-posten.csv', vat: 'umsatzsteuer.csv', assets: 'anlagen.csv', private: 'privat.csv', inquiries: 'rueckfragen.csv', documents: 'dokumente.csv',
        folders: ['dokumente/belege', 'dokumente/rechnungen', 'dokumente/bank'],
      }
    : {
        contents: 'contents.csv', journal: 'journal.csv', accounts: 'accounts.csv', balances: 'balances.csv', receipts: 'receipts.csv', invoices: 'invoices.csv',
        openItems: 'open-items.csv', vat: 'vat.csv', assets: 'assets.csv', private: 'private.csv', inquiries: 'inquiries.csv', documents: 'documents.csv',
        folders: ['documents/receipts', 'documents/invoices', 'documents/bank'],
      };
}

export function yearsOf(range: HandoverRange): number[] {
  const first = Number(range.from.slice(0, 4));
  const last = Number(range.to.slice(0, 4));
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

interface FileUse {
  readonly file: HandoverFile;
  readonly kind: DocumentRow['kind'];
  readonly path: string;
  readonly numbers: Set<string>;
  readonly entryNumbers: Set<number>;
}

const labelFor = (labels: Readonly<Record<string, string>> | undefined, fallback: string | undefined, key: string, locale: HandoverLocale): string => {
  const own = labels === undefined ? undefined : Object.entries(labels).find(([code]) => code === locale || code.startsWith(`${locale}-`))?.[1];
  return own ?? fallback ?? key;
};

/**
 * `preview` makes the plan for the preview only: the same counts, notes and file list, but no PDF is rendered and no table or README text is built
 * (the entries then hold empty bytes), because the preview throws the content away.
 */
export async function buildPlan(context: HandlerContext, deps: PlanDeps, range: HandoverRange, mode: { readonly preview?: boolean } = {}): Promise<HandoverPlan> {
  const preview = mode.preview === true;
  const reader = context.tx.get(HANDOVER_READER);
  const ledger = context.tx.get(LEDGER_STORE);
  const call = async <T>(name: string, input: unknown): Promise<T> => {
    const command = deps.registry.get(name);
    if (command === undefined) throw new Error(`The command ${name} is not registered.`);
    return (await command.handler(input, context)) as T;
  };

  const organization = await reader.organization();
  const locale = localeOf(organization.locale);
  const names = namesOf(locale);
  const createdBy = context.actor.type === 'user' ? ((await reader.userName(context.actor.id)) ?? context.actor.id) : context.actor.type;

  const accounts = await ledger.listAccounts({ activeOnly: false });
  const entries = await reader.entries(range);
  const totals = await reader.accountTotals(range);
  const receipts = await reader.receipts(range);
  const invoices = await reader.invoices(range);
  const openReceipts = await reader.openReceipts(range.to);
  const openInvoices = await reader.openInvoices(range.to);
  const statements = await reader.statements(range);
  const inquiries = await reader.inquiryPosts(range);

  // --- the documents: paths first, so that every table can name them -------------------------------------------------------------------------
  const namer = new PathNamer();
  const uses = new Map<string, FileUse>();
  const place = (folder: string, prefix: string, file: HandoverFile, kind: DocumentRow['kind'], number: string, entryNumbers: readonly number[]): string => {
    let use = uses.get(file.fileId);
    if (use === undefined) {
      use = { file, kind, path: namer.unique(folder, safeName(`${prefix}_${file.name}`)), numbers: new Set(), entryNumbers: new Set() };
      uses.set(file.fileId, use);
    }
    if (number !== '') use.numbers.add(number);
    for (const entryNumber of entryNumbers) use.entryNumbers.add(entryNumber);
    return use.path;
  };
  const receiptPaths = new Map<string, string[]>();
  for (const receipt of receipts) {
    const prefix = receipt.number ?? receipt.issueDate ?? (locale === 'de' ? 'ohne-datum' : 'undated');
    receiptPaths.set(receipt.id, receipt.files.map((file) => place(names.folders[0], prefix, file, 'receipt', receiptLabel(receipt), receipt.entryNumbers)));
  }
  const invoicePaths = new Map<string, string[]>();
  for (const invoice of invoices) {
    invoicePaths.set(
      invoice.id,
      invoice.files.map((file) =>
        place(names.folders[1], `${invoice.number}${file.revision === null ? '' : `_v${file.revision}`}`, file, file.role === 'structured' ? 'invoice_structured' : 'invoice_pdf', invoice.number, invoice.entryNumbers),
      ),
    );
  }
  for (const statement of statements) {
    place(names.folders[2], statement.periodFrom ?? (locale === 'de' ? 'ohne-datum' : 'undated'), statement, 'bank_statement', `${statement.bankAccountName} ${statement.periodFrom ?? ''} ${statement.periodTo ?? ''}`.trim(), []);
  }
  const paths: PathIndex = { receipt: receiptPaths, invoice: invoicePaths };

  // A stored blob that is gone must stop the export here, not half way through the archive.
  const store = context.tx.get(FILE_STORE);
  const missing: string[] = [];
  for (const use of uses.values()) {
    const storageKey = storageKeyFor(use.file.sha256);
    if (!(await store.exists(context.organizationId, storageKey))) missing.push(use.path);
  }
  if (missing.length > 0) {
    throw new DomainError('handover_file_missing', `${missing.length} stored file(s) are missing from the file store and the package cannot be made whole: ${missing.slice(0, 5).join(', ')}.`);
  }

  // --- VAT returns -------------------------------------------------------------------------------------------------------------------------
  type FilingRow = { id: string; formKey: string; formVersion: string; status: string; origin: 'marie' | 'external'; submittedOn: string | null; period: { from: string; to: string } };
  type FilingDetail = { lines: { lineKey: string; label?: string; labels?: Record<string, string>; amount: number }[] };
  const vatReturns: VatReturnData[] = [];
  for (let afterId: string | undefined; ; ) {
    const page = await call<{ filings: FilingRow[]; nextAfterId: string | null }>('vat_return.list', { from: range.from, to: range.to, limit: 200, ...(afterId !== undefined && { afterId }) });
    for (const filing of page.filings) {
      if (filing.status === 'discarded') continue;
      const detail = filing.origin === 'marie' ? await call<FilingDetail>('vat_return.get', { filingId: filing.id }) : { lines: [] };
      vatReturns.push({
        formKey: filing.formKey,
        formVersion: filing.formVersion,
        from: filing.period.from,
        to: filing.period.to,
        status: filing.status,
        origin: filing.origin,
        submittedOn: filing.submittedOn,
        lines: detail.lines.map((line) => ({ key: line.lineKey, label: labelFor(line.labels, line.label, line.lineKey, locale), amount: line.amount })),
      });
    }
    if (page.nextAfterId === null) break;
    afterId = page.nextAfterId;
  }

  // --- the asset register of each year the period touches ------------------------------------------------------------------------------------
  const assetYears: AssetYearData[] = [];
  const pdfs: { readonly path: string; readonly bytes: Uint8Array }[] = [];
  let assetRows = 0;
  const registerUnavailable: number[] = [];
  type RegisterOutput = { year: number; assets: unknown[] };
  type ClassesOutput = { classes: { key: string; labels: Record<string, string> }[] };
  type ExportOutput = { fileName: string; contentBase64: string };
  for (const year of yearsOf(range)) {
    let data: RegisterOutput;
    let classes: ClassesOutput;
    try {
      data = await call<RegisterOutput>('asset.list', { year, includeDrafts: false, includeVoid: false });
      classes = await call<ClassesOutput>('asset.classes', { on: `${year}-12-31` });
    } catch (error) {
      // A country without asset rules, or a year its rules do not reach, has no register: the part stays empty, and the README and the preview say so.
      if (error instanceof DomainError && (error.code === 'assets_not_supported' || error.code === 'outside_knowledge')) {
        registerUnavailable.push(year);
        continue;
      }
      throw error;
    }
    const className = (key: string): string => labelFor(classes.classes.find((candidate) => candidate.key === key)?.labels, undefined, key, locale);
    const table = registerTable(data as never, { locale, className });
    assetYears.push({ year, header: table.header, rows: table.rows });
    assetRows += table.rows.length;
    if (table.rows.length > 0 && preview) {
      pdfs.push({ path: registerFileName(year, 'pdf', locale), bytes: new Uint8Array(0) });
    } else if (table.rows.length > 0) {
      const exported = await call<ExportOutput>('asset.register_export', { year, format: 'pdf', locale });
      pdfs.push({ path: registerFileName(year, 'pdf', locale), bytes: new Uint8Array(Buffer.from(exported.contentBase64, 'base64')) });
    }
  }

  // --- private money --------------------------------------------------------------------------------------------------------------------------
  const privateIds = privateAccountIds(accounts);
  const privateRows = privateIds.length === 0 ? [] : (await ledger.accountLines(privateIds, range)).map(privateRowOf);

  // --- the tables --------------------------------------------------------------------------------------------------------------------------
  const entryIndex = new Map(entries.map((entry) => [entry.id, { sequenceNo: entry.sequenceNo }]));
  const base = { baseCurrency: organization.baseCurrency, locale, paths };
  const lineCount = entries.reduce((sum, entry) => sum + entry.lines.length, 0);
  const openItemCount = openReceipts.length + openInvoices.length;
  const documentRows: DocumentRow[] = [...uses.values()].map((use) => ({ path: use.path, kind: use.kind, number: [...use.numbers].join(' | '), entryNumbers: [...use.entryNumbers].sort((a, b) => a - b) }));
  const counts: HandoverCounts = {
    entries: entries.length,
    entryLines: lineCount,
    accounts: accounts.length,
    receipts: receipts.length,
    invoices: invoices.length,
    openItems: openItemCount,
    vatReturns: vatReturns.length,
    assets: assetRows,
    privateRows: privateRows.length,
    inquiryPosts: inquiries.length,
    statements: statements.length,
  };
  const generated: { path: string; description: string; text: () => string }[] = [];
  const add = (path: string, de: string, en: string, text: () => string): void => {
    generated.push({ path, description: locale === 'de' ? de : en, text });
  };
  add(names.journal, 'Eine Zeile je Buchungszeile: Buchungsnummer, Datum, Konto, Soll und Haben, Steuer, Herkunft, Storno-Bezüge, wer gebucht hat, Pfade der Dokumente.', 'One row per entry line: entry number, date, account, debit and credit, tax, source, reversal links, who posted, paths of the documents.', () => journalCsv({ entries, accounts, receipts, invoices, paths, locale }));
  add(names.accounts, 'Kontenplan: Konto, Name, Art, aktiv.', 'Chart of accounts: key, name, type, active.', () => accountsCsv(accounts, locale));
  add(names.balances, 'Salden je Konto: zu Beginn des Zeitraums, Bewegung (Soll, Haben) und am Ende.', 'Balances per account: at the start of the period, movement (debit, credit) and at the end.', () => balancesCsv(accounts, totals, locale));
  add(names.receipts, 'Belege des Zeitraums mit Beträgen, Status, Buchungsnummern und Pfaden der Dateien.', 'Receipts of the period with amounts, status, entry numbers and paths of the files.', () => receiptsCsv(receipts, base));
  add(names.invoices, 'Ausgestellte Rechnungen (auch Stornos und Gutschriften) mit Beträgen, Status, Zahlungen, Buchungsnummern und Pfaden der Dateien.', 'Issued invoices (cancellations and credit notes too) with amounts, status, payments, entry numbers and paths of the files.', () => invoicesCsv(invoices, base));
  add(names.openItems, 'Belege und Rechnungen, die am Ende des Zeitraums nicht vollständig bezahlt waren, mit dem offenen Betrag.', 'Receipts and invoices not fully paid at the end of the period, with what is open.', () => openItemsCsv(openReceipts, openInvoices, locale));
  add(names.vat, 'Gespeicherte Umsatzsteuer-Meldungen, die den Zeitraum berühren, mit Kennzahl und Betrag je Zeile.', 'Stored VAT returns that overlap the period, with line key and amount per line.', () => vatReturnsCsv(vatReturns, locale));
  add(names.assets, 'Anlageverzeichnis der Kalenderjahre, die der Zeitraum berührt (eine Zeile je Anlage und Jahr).', 'Asset register of the calendar years the period touches (one row per asset and year).', () => assetsCsv(assetYears, locale));
  add(names.private, 'Privatentnahmen, Privateinlagen, Einkommensteuer und privat bezahlte Belege im Zeitraum.', 'Withdrawals, deposits, income tax and receipts paid privately in the period.', () => privateCsv({ rows: privateRows, entries: entryIndex, receipts: new Map(receipts.map((receipt) => [receipt.id, receiptLabel(receipt)])), invoices: new Map(invoices.map((invoice) => [invoice.id, invoice.number])), locale }));
  add(names.inquiries, 'Gesendete Beiträge der Rückfragen zu Sachen dieses Pakets und allgemeine Rückfragen des Zeitraums.', 'Sent posts of the inquiries about things of this package and the general inquiries of the period.', () => inquiriesCsv(inquiries, locale));
  add(names.documents, 'Alle Dokumentdateien mit Pfad, Art, Nummer der Sache und Buchungsnummern.', 'Every document file with path, kind, number of the thing and entry numbers.', () => documentsCsv(documentRows, locale));

  const asBytes = (path: string, text: () => string): PlanEntry => ({ kind: 'bytes', path, bytes: preview ? new Uint8Array(0) : encoder.encode(text()), compress: true });
  const pdfEntries: PlanEntry[] = pdfs.map((pdf) => ({ kind: 'bytes', path: pdf.path, bytes: pdf.bytes, compress: false }));
  const documentEntries: PlanEntry[] = [...uses.values()].map((use) => ({ kind: 'stored', path: use.path, fileId: use.file.fileId, size: use.file.size, sha256: use.file.sha256 }));
  const documentBytes = documentEntries.reduce((sum, entry) => sum + (entry.kind === 'stored' ? entry.size : 0), 0);

  const fileList = [
    { path: names.contents, description: locale === 'de' ? 'Jede Datei des Pakets mit Größe und SHA-256.' : 'Every file of the package with its size and SHA-256.' },
    ...generated.map(({ path, description }) => ({ path, description })),
    ...pdfs.map((pdf) => ({ path: pdf.path, description: locale === 'de' ? 'Anlageverzeichnis des Jahres als PDF.' : 'Asset register of the year as a PDF.' })),
  ];
  const readme = (): string => readmeText({
    locale,
    organization: organization.name,
    baseCurrency: organization.baseCurrency,
    from: range.from,
    to: range.to,
    createdAt: context.now,
    createdBy,
    version: deps.version ?? null,
    files: fileList,
    counts,
    documents: { count: documentEntries.length },
    registerUnavailable,
    contentsFile: names.contents,
    documentFolders: names.folders,
  });
  const body: PlanEntry[] = [asBytes(readmeName(locale), readme), ...generated.map((file) => asBytes(file.path, file.text)), ...pdfEntries, ...documentEntries];
  const contents = (): string => contentsCsv(
    body.map((entry) => (entry.kind === 'bytes' ? { path: entry.path, size: entry.bytes.length, sha256: sha256Of(entry.bytes) } : { path: entry.path, size: entry.size, sha256: entry.sha256 })),
    locale,
  );
  const all: PlanEntry[] = [body[0] as PlanEntry, asBytes(names.contents, contents), ...body.slice(1)];

  // --- notes for the preview: they inform, nothing blocks ----------------------------------------------------------------------------------
  const notes: HandoverNote[] = [];
  const note = (code: string, count: number): void => {
    if (count > 0) notes.push({ code, count });
  };
  note('receipts_needs_review', receipts.filter((receipt) => receipt.status === 'needs_review').length);
  note('receipts_ready_not_booked', receipts.filter((receipt) => receipt.status === 'ready').length);
  note('draft_entries', await reader.draftEntryCount(range));
  let unsubmitted = 0;
  for (const year of yearsOf(range)) {
    try {
      const periods = await call<{ periods: { from: string; to: string; state: string }[] }>('vat_return.periods', { year });
      unsubmitted += periods.periods.filter((period) => period.from <= range.to && period.to >= range.from && ['figures', 'prepared', 'correction'].includes(period.state)).length;
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
    }
  }
  note('vat_periods_not_submitted', unsubmitted);
  note('inquiries_not_done', new Set(inquiries.filter((post) => post.state !== 'done').map((post) => post.inquiryId)).size);
  let unposted = 0;
  const today = context.now.toISOString().slice(0, 10);
  for (const year of yearsOf(range)) {
    if (today < `${year}-12-01`) continue;
    try {
      unposted += (await unpostedDepreciation(context, deps.countries, year, `${year}-12-31`)).assets;
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
    }
  }
  note('depreciation_not_posted', unposted);
  note('asset_register_unavailable', registerUnavailable.length);

  return { range, locale, entries: all, counts, documents: { count: documentEntries.length, bytes: documentBytes }, notes, fileList };
}
