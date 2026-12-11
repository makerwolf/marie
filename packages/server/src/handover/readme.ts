import type { HandoverLocale } from './csv.js';

export interface HandoverCounts {
  readonly entries: number;
  readonly entryLines: number;
  readonly accounts: number;
  readonly receipts: number;
  readonly invoices: number;
  readonly openItems: number;
  readonly vatReturns: number;
  readonly assets: number;
  readonly privateRows: number;
  readonly inquiryPosts: number;
  readonly statements: number;
}

export interface ReadmeInput {
  readonly locale: HandoverLocale;
  readonly organization: string;
  readonly baseCurrency: string;
  readonly from: string;
  readonly to: string;
  readonly createdAt: Date;
  readonly createdBy: string;
  /** The version of the program, when it is known. */
  readonly version: string | null;
  /** One line per generated file: its path and what it holds. */
  readonly files: readonly { readonly path: string; readonly description: string }[];
  readonly counts: HandoverCounts;
  readonly documents: { readonly count: number };
  /** Years the asset register could not be made for (the rules of the country do not reach them). */
  readonly registerUnavailable: readonly number[];
  /** The name of the list of contents and the three folders of the documents. */
  readonly contentsFile: string;
  readonly documentFolders: readonly [string, string, string];
}

export const readmeName = (locale: HandoverLocale): string => (locale === 'de' ? 'LIESMICH.txt' : 'README.txt');

/** The plain text that opens the package: what it is, what is in which file, the counts and the rules by which things were chosen. */
export function readmeText(input: ReadmeInput): string {
  const de = input.locale === 'de';
  const t = (german: string, english: string): string => (de ? german : english);
  const c = input.counts;
  const stamp = input.createdAt.toISOString();
  const lines: string[] = [
    t('Übergabepaket', 'Handover package'),
    '=============',
    '',
    `${t('Unternehmen', 'Organization')}: ${input.organization}`,
    `${t('Zeitraum', 'Period')}: ${input.from} ${t('bis', 'to')} ${input.to} (${t('beide Tage eingeschlossen', 'both days included')})`,
    `${t('Erstellt am', 'Created on')}: ${stamp}`,
    `${t('Erstellt von', 'Created by')}: ${input.createdBy}`,
    ...(input.version === null ? [] : [`MARIE ${t('Version', 'version')}: ${input.version}`]),
    `${t('Basiswährung', 'Base currency')}: ${input.baseCurrency}`,
    '',
    t(
      'Dieses Paket enthält die Bücher des Zeitraums als Dateien, die kein Programm von MARIE brauchen: Tabellen als CSV und die Dokumente selbst.',
      'This package holds the books of the period as files that need no program of MARIE: tables as CSV and the documents themselves.',
    ),
    '',
    t('Dateien', 'Files'),
    '------',
    ...input.files.map((file) => `${file.path}: ${file.description}`),
    t(
      `${input.documentFolders.join(', ')}: die gespeicherten Dateien, benannt als <Nummer oder Datum>_<ursprünglicher Name>.`,
      `${input.documentFolders.join(', ')}: the stored files, named <number or date>_<original name>.`,
    ),
    '',
    t('Mengen', 'Counts'),
    '------',
    `${t('Buchungen', 'Entries')}: ${c.entries} (${c.entryLines} ${t('Buchungszeilen', 'lines')})`,
    `${t('Konten', 'Accounts')}: ${c.accounts}`,
    `${t('Belege', 'Receipts')}: ${c.receipts}`,
    `${t('Rechnungen', 'Invoices')}: ${c.invoices}`,
    `${t('Offene Posten', 'Open items')}: ${c.openItems}`,
    `${t('Umsatzsteuer-Meldungen', 'VAT returns')}: ${c.vatReturns}`,
    `${t('Anlagen (Zeilen)', 'Assets (rows)')}: ${c.assets}`,
    `${t('Private Buchungszeilen', 'Private lines')}: ${c.privateRows}`,
    `${t('Beiträge zu Rückfragen', 'Inquiry posts')}: ${c.inquiryPosts}`,
    `${t('Kontoauszugsdateien', 'Bank statement files')}: ${c.statements}`,
    `${t('Dokumente (Dateien)', 'Documents (files)')}: ${input.documents.count}`,
    '',
    t('Was in den Zeitraum gehört', 'What belongs to the period'),
    '--------------------------',
    t(
      '- Buchungen: gebuchte Buchungen mit einem Buchungsdatum im Zeitraum, Stornobuchungen eingeschlossen und als solche gekennzeichnet. Entwürfe sind nicht enthalten.',
      '- Entries: posted entries with an entry date in the period, reversals included and marked. Drafts are not included.',
    ),
    t(
      '- Belege und Rechnungen: jene, die eine Buchung im Zeitraum haben, und jene, deren Belegdatum (Rechnungsdatum) im Zeitraum liegt, auch wenn sie nicht bezahlt sind. Rechnungen enthalten Stornorechnungen und Gutschriften, keine Angebote und keine Entwürfe. Abgelehnte Belege und Duplikate sind nicht enthalten.',
      '- Receipts and invoices: those with an entry in the period and those whose document date lies in the period, even when unpaid. Invoices include cancellations and credit notes, no estimates and no drafts. Rejected receipts and duplicates are not included.',
    ),
    t(
      '- Dokumente: jede gespeicherte Datei dieser Belege und Rechnungen; bei ausgestellten Rechnungen die gespeicherte PDF-Datei und die E-Rechnung (XML) in jeder ausgestellten Fassung; dazu die Kontoauszugsdateien, die einen Umsatz im Zeitraum enthalten (jeweils die ganze Datei, sie kann auch Tage außerhalb des Zeitraums enthalten).',
      '- Documents: every stored file of those receipts and invoices; for issued invoices the stored PDF and the e-invoice (XML) in every version as it was issued; and the bank statement files that hold a transaction in the period (each as a whole file, which can also cover days outside the period).',
    ),
    t(
      '- Offene Posten: Belege und Rechnungen, die am Ende des Zeitraums nicht vollständig bezahlt waren, gerechnet aus den Zahlungen bis zu diesem Tag. Ein Beleg gilt als bezahlt, wenn eine gebuchte Buchung ihn trägt.',
      '- Open items: receipts and invoices that were not fully paid at the end of the period, worked out from the payments up to that day. A receipt counts as paid when a posted entry carries it.',
    ),
    t(
      '- Umsatzsteuer: gespeicherte Meldungen, deren Zeitraum den Zeitraum des Pakets berührt (ohne verworfene), mit allen Zeilen.',
      '- VAT: stored returns whose period overlaps the period of the package (discarded ones left out), with all their lines.',
    ),
    t(
      '- Anlagen: das Anlageverzeichnis für jedes Kalenderjahr, das der Zeitraum berührt (Tabelle und PDF).',
      '- Assets: the asset register for every calendar year the period touches (table and PDF).',
    ),
    ...(input.registerUnavailable.length === 0
      ? []
      : [
          t(
            `- Für diese Jahre konnte kein Anlageverzeichnis erstellt werden, weil die Regeln des Landes sie nicht abdecken: ${input.registerUnavailable.join(', ')}.`,
            `- No asset register could be made for these years, because the rules of the country do not reach them: ${input.registerUnavailable.join(', ')}.`,
          ),
        ]),
    t(
      '- Rückfragen: gesendete Beiträge zu Rückfragen über eine Sache dieses Pakets und allgemeine Rückfragen, die im Zeitraum begonnen wurden.',
      '- Inquiries: sent posts of inquiries about a thing of this package and general inquiries started in the period.',
    ),
    '',
    t('Hinweise zum Lesen', 'Notes on reading'),
    '-------------------',
    t(
      '- CSV: UTF-8 mit Byte-Order-Mark, Strichpunkt als Trennzeichen, Zeilenende CRLF, Dezimalkomma, Datum als JJJJ-MM-TT, Beträge in der Basiswährung mit zwei Nachkommastellen.',
      '- CSV: UTF-8 with a byte order mark, semicolon as separator, CRLF line ends, decimal point, dates as YYYY-MM-DD, amounts in the base currency with two decimals.',
    ),
    t(
      '- Soll und Haben stehen in getrennten Spalten; Salden zählen Soll positiv.',
      '- Debit and credit stand in separate columns; balances count debit as positive.',
    ),
    t(
      '- Belege und Rechnungen in einer Fremdwährung zeigen den Betrag in der Originalwährung in eigenen Spalten; in der Basiswährung steht bei ihnen nur der Bruttobetrag eines gebuchten Belegs (Rechnungen in Fremdwährung haben dort keinen Betrag).',
      '- Receipts and invoices in a foreign currency show the amount in the original currency in columns of their own; in the base currency only the gross amount of a booked receipt is given (invoices in a foreign currency have no amount there).',
    ),
    t(
      '- Die Spalten "Buchungsnummern" nennen alle gebuchten Buchungen der Sache, auch solche außerhalb des Zeitraums.',
      '- The columns "Entry numbers" name all posted entries of the thing, also those outside the period.',
    ),
    t(
      `- ${input.contentsFile} nennt jede Datei des Pakets mit Größe und SHA-256-Prüfsumme (sich selbst nennt sie nicht).`,
      `- ${input.contentsFile} lists every file of the package with its size and SHA-256 checksum (not itself).`,
    ),
    t(
      '- Das Paket enthält personenbezogene und vertrauliche Daten. Jeder Download wird protokolliert (Zugriffsprotokoll der Dateien und Prüfprotokoll).',
      '- The package holds personal and confidential data. Every download is logged (the access log of the files and the audit log).',
    ),
    '',
  ];
  return lines.join('\r\n');
}
