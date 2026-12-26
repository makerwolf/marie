/**
 * The asset register of a year as a file (ADR-0028 section 5): a table model built from the rows `asset.list` gives, a CSV writer and a
 * hand-over to a PDF renderer that the server supplies (this package has no PDF library). The fields a register must show: acquisition date, cost, name and
 * address of the supplier, expected useful life, yearly depreciation, remaining value.
 */

export type RegisterLocale = 'de' | 'en';

/** The part of an `asset.list` row the export needs. */
export interface RegisterRow {
  readonly designation: string;
  readonly assetClass: string;
  readonly supplierName: string | null;
  readonly supplierAddress: string | null;
  readonly acquisitionDate: string;
  readonly inServiceDate: string;
  readonly cost: number;
  readonly usefulLifeYears: number;
  readonly depreciation: number;
  readonly posted: { readonly amount: number } | null;
  readonly remainingValue: number;
  readonly state: 'draft' | 'active' | 'void';
  readonly disposal: { readonly date: string; readonly kind: 'sold' | 'scrapped' | 'returned' | 'withdrawn'; readonly bookValue: number } | null;
  readonly carriedOver: { readonly on: string; readonly value: number } | null;
}

export interface RegisterData {
  readonly year: number;
  readonly assets: readonly RegisterRow[];
  readonly totals: { readonly cost: number; readonly depreciation: number; readonly posted: number; readonly remainingValue: number };
}

/** A table the PDF renderer lays out: every cell is text already formatted for the language. */
export interface RegisterPdfDocument {
  readonly language: RegisterLocale;
  readonly title: string;
  /** The organization and the date of creation. */
  readonly subtitle: string;
  readonly pageLabel: string;
  readonly columns: readonly { readonly header: string; readonly align: 'left' | 'right'; readonly weight: number }[];
  readonly rows: readonly (readonly string[])[];
  readonly totals: readonly string[];
  /** Printed under the table and, the first one, at the foot of every page. */
  readonly footnotes: readonly string[];
  readonly createdAt: Date;
  readonly author: string;
}

export interface RegisterPdfRenderer {
  render(document: RegisterPdfDocument): Promise<Uint8Array>;
}

const TEXTS = {
  de: {
    title: 'Anlageverzeichnis',
    created: 'Erstellt am',
    page: 'Seite',
    designation: 'Bezeichnung',
    class: 'Klasse',
    supplier: 'Lieferant',
    supplierName: 'Lieferant (Name)',
    supplierAddress: 'Lieferant (Anschrift)',
    acquired: 'Anschaffung',
    inService: 'Inbetriebnahme',
    cost: 'Anschaffungskosten',
    acquiredShort: 'Angeschafft',
    inServiceShort: 'In Betrieb',
    costShort: 'Kosten',
    life: 'Nutzungsdauer (Jahre)',
    lifeShort: 'ND (J.)',
    takenOverOn: 'Übernommen am',
    takenOverValue: 'Übernommener Restwert',
    takenOver: 'Übernommen',
    start: 'Wert Jahresbeginn',
    depreciation: 'AfA des Jahres',
    depreciationStatus: 'AfA Status',
    posted: 'gebucht',
    planned: 'geplant',
    disposalDate: 'Abgang am',
    disposalKind: 'Abgangsart',
    disposalBookValue: 'Buchwert bei Abgang',
    disposal: 'Abgang',
    remaining: 'Restwert Jahresende',
    totals: 'Summe',
    sold: 'verkauft',
    scrapped: 'verschrottet',
    returned: 'zurückgegeben',
    withdrawn: 'entnommen',
    notPosted: 'Geplante AfA ist noch nicht gebucht.',
    basis: 'Lineare Abschreibung; Restwerte aus dem Plan der Anschaffungskosten.',
    basisTakenOver: 'Lineare Abschreibung. Restwerte aus dem Plan der Anschaffungskosten; bei übernommenen Anlagen (Spalte „Übernommen“) vom übernommenen Restwert und der übernommenen Restnutzungsdauer an.',
  },
  en: {
    title: 'Asset register',
    created: 'Created on',
    page: 'Page',
    designation: 'Designation',
    class: 'Class',
    supplier: 'Supplier',
    supplierName: 'Supplier (name)',
    supplierAddress: 'Supplier (address)',
    acquired: 'Acquired',
    inService: 'In service',
    cost: 'Cost',
    acquiredShort: 'Acquired',
    inServiceShort: 'In service',
    costShort: 'Cost',
    life: 'Useful life (years)',
    lifeShort: 'Life (y.)',
    takenOverOn: 'Taken over on',
    takenOverValue: 'Remaining value taken over',
    takenOver: 'Taken over',
    start: 'Value at start of year',
    depreciation: 'Depreciation of the year',
    depreciationStatus: 'Depreciation status',
    posted: 'posted',
    planned: 'planned',
    disposalDate: 'Disposal date',
    disposalKind: 'Disposal kind',
    disposalBookValue: 'Book value at disposal',
    disposal: 'Disposal',
    remaining: 'Remaining value at year end',
    totals: 'Total',
    sold: 'sold',
    scrapped: 'scrapped',
    returned: 'returned',
    withdrawn: 'withdrawn',
    notPosted: 'Planned depreciation is not posted yet.',
    basis: 'Straight-line depreciation; remaining values come from the plan of the cost.',
    basisTakenOver: 'Straight-line depreciation. Remaining values come from the plan of the cost; for assets taken over (column "Taken over") from the remaining value and remaining life taken over.',
  },
} as const;

/** An amount in minor units as a plain decimal: `12,34` (de) or `12.34` (en); no grouping, for the CSV. */
export function plainAmount(minor: number, locale: RegisterLocale): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.trunc(abs / 100)}${locale === 'de' ? ',' : '.'}${String(abs % 100).padStart(2, '0')}`;
}

/** An amount with thousands separators for the page: `1.234,56` (de) or `1,234.56` (en). */
export function groupedAmount(minor: number, locale: RegisterLocale): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const whole = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, locale === 'de' ? '.' : ',');
  return `${sign}${whole}${locale === 'de' ? ',' : '.'}${String(abs % 100).padStart(2, '0')}`;
}

function displayDate(iso: string, locale: RegisterLocale): string {
  const [year, month, day] = iso.split('-');
  return locale === 'de' ? `${day}.${month}.${year}` : iso;
}

export function registerFileName(year: number, format: 'pdf' | 'csv', locale: RegisterLocale): string {
  return `${locale === 'de' ? 'anlageverzeichnis' : 'asset-register'}-${year}.${format}`;
}

/**
 * The depreciation of the year as it stands: the posted amount where an entry is in force, else the planned one. The two differ where a
 * year was posted in full and the asset was disposed of in its first half afterwards (the plan then shows the half amount).
 */
export function depreciationOf(row: RegisterRow): number {
  return row.posted?.amount ?? row.depreciation;
}

/**
 * The value of the asset at the start of the year: what is left at its end, plus what was written off in the year and, in the year of its
 * disposal, the book value that went out. An asset bought in the year was not there at its start: 0. A taken-over asset has its
 * remaining value in the year of the carry-over (the formula gives it).
 */
export function valueAtStart(row: RegisterRow, year: number): number {
  const firstYear = Math.min(Number(row.acquisitionDate.slice(0, 4)), Number(row.inServiceDate.slice(0, 4)));
  if (row.carriedOver === null && firstYear >= year) return 0;
  const disposedThisYear = row.disposal !== null && Number(row.disposal.date.slice(0, 4)) === year;
  return row.remainingValue + depreciationOf(row) + (disposedThisYear && row.disposal !== null ? row.disposal.bookValue : 0);
}

/** The rows that count: a void asset is no part of the register (as in the totals of `asset.list`). */
function countedRows(data: RegisterData): readonly RegisterRow[] {
  return data.assets.filter((row) => row.state !== 'void');
}

function totalsOf(data: RegisterData): { cost: number; start: number; depreciation: number; remaining: number; anyPlanned: boolean } {
  const rows = countedRows(data);
  return {
    cost: data.totals.cost,
    start: rows.reduce((sum, row) => sum + valueAtStart(row, data.year), 0),
    depreciation: rows.reduce((sum, row) => sum + depreciationOf(row), 0),
    remaining: data.totals.remainingValue,
    anyPlanned: rows.some((row) => row.depreciation > 0 && row.posted === null),
  };
}

/** Quotes a CSV field when it holds the separator, a quote or a line break. */
export function csvField(value: string): string {
  return /[;"\r\n]/u.test(value) ? `"${value.replace(/"/gu, '""')}"` : value;
}

/**
 * A text of a person or an import as a CSV field: one that starts with `=`, `+`, `-` or `@` (also after spaces, tabs or line breaks, which a
 * spreadsheet skips) or with a tab, carriage return or line feed would be run as a formula by a spreadsheet, so it gets an apostrophe in front.
 * Not for amounts (a negative amount starts with `-`).
 */
export function csvText(value: string): string {
  return /^(?:[ \t\r\n]*[=+\-@]|[\t\r\n])/u.test(value) ? `'${value}` : value;
}

/** The header, the asset rows and the totals row of the register as text fields (the table behind the CSV; the handover package puts several years into one file). */
export function registerTable(
  data: RegisterData,
  input: { readonly locale: RegisterLocale; readonly className: (key: string) => string },
): { readonly header: string[]; readonly rows: string[][]; readonly totals: string[] } {
  const { locale } = input;
  const t = TEXTS[locale];
  const money = (minor: number): string => plainAmount(minor, locale);
  const header = [
    t.designation, t.class, t.supplierName, t.supplierAddress, t.acquired, t.inService, t.cost, t.life,
    t.takenOverOn, t.takenOverValue, t.start, t.depreciation, t.depreciationStatus,
    t.disposalDate, t.disposalKind, t.disposalBookValue, t.remaining,
  ];
  const rows: string[][] = [];
  for (const row of countedRows(data)) {
    rows.push([
      csvText(row.designation),
      csvText(input.className(row.assetClass)),
      csvText(row.supplierName ?? ''),
      csvText(row.supplierAddress ?? ''),
      row.acquisitionDate,
      row.inServiceDate,
      money(row.cost),
      String(row.usefulLifeYears),
      row.carriedOver?.on ?? '',
      row.carriedOver === null ? '' : money(row.carriedOver.value),
      money(valueAtStart(row, data.year)),
      money(depreciationOf(row)),
      row.depreciation === 0 && row.posted === null ? '' : row.posted === null ? t.planned : t.posted,
      row.disposal?.date ?? '',
      row.disposal === null ? '' : t[row.disposal.kind],
      row.disposal === null ? '' : money(row.disposal.bookValue),
      money(row.remainingValue),
    ]);
  }
  const totals = totalsOf(data);
  const sum = new Array<string>(header.length).fill('');
  sum[0] = t.totals;
  sum[6] = money(totals.cost);
  sum[10] = money(totals.start);
  sum[11] = money(totals.depreciation);
  sum[16] = money(totals.remaining);
  return { header, rows, totals: sum };
}

export function registerCsv(data: RegisterData, input: { readonly locale: RegisterLocale; readonly className: (key: string) => string }): string {
  const table = registerTable(data, input);
  const lines: string[][] = [table.header, ...table.rows, table.totals];
  // BOM so that a spreadsheet reads the umlauts as UTF-8; CRLF as the usual line end of CSV.
  return `\ufeff${lines.map((fields) => fields.map(csvField).join(';')).join('\r\n')}\r\n`;
}

export function registerPdfDocument(
  data: RegisterData,
  input: { readonly locale: RegisterLocale; readonly className: (key: string) => string; readonly organizationName: string; readonly createdAt: Date },
): RegisterPdfDocument {
  const { locale } = input;
  const t = TEXTS[locale];
  const money = (minor: number): string => groupedAmount(minor, locale);
  const day = (iso: string): string => displayDate(iso, locale);
  const rows = countedRows(data).map((row) => {
    const status = row.depreciation === 0 && row.posted === null ? '' : `\n${row.posted === null ? t.planned : t.posted}`;
    return [
      row.designation,
      input.className(row.assetClass),
      [row.supplierName, row.supplierAddress].filter((part): part is string => part !== null && part !== '').join('\n'),
      day(row.acquisitionDate),
      day(row.inServiceDate),
      money(row.cost),
      String(row.usefulLifeYears),
      row.carriedOver === null ? '' : `${day(row.carriedOver.on)}\n${money(row.carriedOver.value)}`,
      money(valueAtStart(row, data.year)),
      `${money(depreciationOf(row))}${status}`,
      row.disposal === null ? '' : `${day(row.disposal.date)}\n${t[row.disposal.kind]}\n${money(row.disposal.bookValue)}`,
      money(row.remainingValue),
    ];
  });
  const totals = totalsOf(data);
  const created = day(input.createdAt.toISOString().slice(0, 10));
  return {
    language: locale,
    title: `${t.title} ${data.year}`,
    subtitle: [input.organizationName, `${t.created} ${created}`].filter((part) => part !== '').join(' · '),
    pageLabel: t.page,
    columns: [
      { header: t.designation, align: 'left', weight: 13 },
      { header: t.class, align: 'left', weight: 9 },
      { header: t.supplier, align: 'left', weight: 14 },
      { header: t.acquiredShort, align: 'left', weight: 8 },
      { header: t.inServiceShort, align: 'left', weight: 8 },
      { header: t.costShort, align: 'right', weight: 8 },
      { header: t.lifeShort, align: 'right', weight: 4 },
      { header: t.takenOver, align: 'right', weight: 8 },
      { header: t.start, align: 'right', weight: 8 },
      { header: t.depreciation, align: 'right', weight: 8 },
      { header: t.disposal, align: 'right', weight: 8 },
      { header: t.remaining, align: 'right', weight: 8 },
    ],
    rows,
    totals: [t.totals, '', '', '', '', money(totals.cost), '', '', money(totals.start), money(totals.depreciation), '', money(totals.remaining)],
    footnotes: [...(totals.anyPlanned ? [t.notPosted] : []), (countedRows(data).some((row) => row.carriedOver !== null) ? t.basisTakenOver : t.basis)],
    createdAt: input.createdAt,
    author: input.organizationName,
  };
}
