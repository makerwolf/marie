/**
 * Source references for the chart template and the tax-code form lines. Every
 * URL below was opened on the `checkedOn` date; the law texts are the
 * consolidated versions at RIS, the form guides are the BMF PDFs.
 */
import type { SourceRef } from '@marie/country-api';

export const CHECKED_ON = '2026-11-26';

export const source = (citation: string, url: string): SourceRef => ({
  citation,
  url,
  checkedOn: CHECKED_ON,
  reviewedByTaxAdvisor: false,
});

const risUrl = (lawNumber: number, paragraph: string) =>
  `https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=${lawNumber}&Paragraf=${paragraph}`;

export const USTG_URL = (paragraph: string) => risUrl(10004873, paragraph);
export const BAO_URL = (paragraph: string) => risUrl(10003940, paragraph);
/** Arbeitsruhegesetz, whose § 7 Abs 2 lists the public holidays. */
export const ARG_URL = (paragraph: string) => risUrl(10008541, paragraph);
export const ESTG_URL = (paragraph: string) => risUrl(10004570, paragraph);
/** The Binnenmarktregelung (Art. 1 to 29), documented by RIS as a law of its own. */
export const BMR_URL = 'https://www.ris.bka.gv.at/GeltendeFassung.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004929';

/** BMF guide to forms E 1 and E 1a for 2025, version 14.11.2025. No guide for 2026 was published on the check date. */
export const E2_URL = 'https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfd/2025/E2.pdf';
/** BMF guide to the annual VAT return 2025, version 03.10.2025. */
export const U1A_URL = 'https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfd/2025/U1a.pdf';
/** BMF form U 30 for 2026, version of 13.03.2026. */
export const U30_URL = 'https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfs/2026/U30.pdf?open=download';

export const e2Note = (note: string, line: string): SourceRef =>
  source(`E 2 (Ausfüllhilfe E 1/E 1a 2025, Version 14.11.2025), Anm. ${note}, Kennzahl ${line}`, E2_URL);

export const u1aNote = (notes: string): SourceRef =>
  source(`U 1a (Ausfüllhilfe Umsatzsteuererklärung 2025, Version 03.10.2025), Anm. ${notes}`, U1A_URL);

export const u30Item = (items: string, kz: string): SourceRef =>
  source(`U 30-PDF-2026 (Version 13.03.2026), Ziffer ${items}, Kennzahl ${kz}`, U30_URL);

/** BMF form E 1a for 2025, version of 24.10.2025. */
export const E1A_2025_URL = 'https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfs/2025/E1a.pdf?open=download';
