/**
 * Austria: what an outgoing invoice must contain, which notes it carries, which tax code a supply gets, how numbers and
 * identifiers look. Every rule below cites a provision of the consolidated UStG that was opened at RIS on the
 * `checkedOn` date (docs/spikes/0024-invoices-notes.md quotes the decisive sentences). Nothing is reviewed by a tax
 * advisor. What could not be verified is not a rule here: it is at most a warning, and listed under "Unverified" in the notes.
 */
import type {
  IdentifierCheck,
  IdentifierKind,
  AdvanceFinalSupport,
  EstimateFacts,
  InvoiceContext,
  InvoiceFacts,
  InvoiceIssue,
  InvoiceLabelTable,
  InvoiceNote,
  IsoDate,
  IssueSeverity,
  LocalizedText,
  NumberingConstraints,
  RequiredSellerStatement,
  SellerStatementFacts,
  SourceRef,
  SupplyContext,
  SupplyKind,
  TaxResolution,
  TaxSuggestion,
} from '@marie/country-api';
import { OutsideKnowledgeError } from '@marie/country-api';
import { KNOWLEDGE_UNTIL } from './knowledge.js';
import { BMR_URL, KSCHG_URL, USTG_URL, source } from './sources.js';

// The rules for issuing invoices start in 2026 (MARIE issues no invoice dated 2025, and § 11 Abs 12 UStG had a different scope before
// 2025-12-24); they end with the shared end of the module's knowledge, which also covers 2027 (§ 11 UStG, Fassung 2027-01-01, read at RIS on 2026-12-05: unchanged).
const KNOWLEDGE_FROM: IsoDate = '2026-01-01';

const text = (de: string, en: string): LocalizedText => ({ 'de-AT': de, en });

export const AT_TAX_CODES = {
  standard: 'AT:vat.standard',
  reduced13: 'AT:vat.reduced_13',
  reduced10: 'AT:vat.reduced_10',
  reduced49: 'AT:vat.reduced_4_9',
  special19: 'AT:vat.special_19',
  smallBusiness: 'AT:vat.exempt.small_business',
  euB2bService: 'AT:vat.out_of_scope.eu_b2b_service',
  thirdCountryService: 'AT:vat.out_of_scope.third_country_service',
  intraCommunitySupply: 'AT:vat.exempt.intra_community_supply',
} as const;

/** Exempt supplies without input tax deduction that may be invoiced (ADR-0046); the invoice says that an exemption applies. */
export const EXEMPT_INVOICE_CODES: readonly string[] = [
  'AT:vat.exempt.real_estate_supply',
  'AT:vat.exempt.no_deduction_counted',
  'AT:vat.exempt.no_deduction_not_counted',
];

export const NOTE_EXEMPTION = 'AT:invoice_note.exemption';
export const NOTE_INTRA_COMMUNITY = 'AT:invoice_note.intra_community_supply';
export const NOTE_SMALL_BUSINESS = 'AT:invoice_note.small_business';
export const NOTE_RECIPIENT_LIABLE = 'AT:invoice_note.recipient_liable';
export const NOTE_REPLACES_EARLIER = 'AT:invoice_note.replaces_earlier_version';

/**
 * The 27 member states by ISO 3166-1 alpha-2 code. Read on 2026-11-26 at
 * https://european-union.europa.eu/principles-countries-history/eu-countries_en (both pages of the list).
 */
export const EU_MEMBER_STATES: readonly string[] = [
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
];

// --- sources ---------------------------------------------------------------------------------------------------------

const ustg = (citation: string, paragraph = '11'): SourceRef => source(citation, USTG_URL(paragraph));
/** The Binnenmarktregelung (UStG Anhang), read at RIS on 2026-12-12 (Art. 6, 7 and 11). */
const bmr = (citation: string): SourceRef => source(citation, BMR_URL);

const SRC = {
  nameAddressSeller: ustg('§ 11 Abs 1 Z 3 lit a UStG ("den Namen und die Anschrift des liefernden oder leistenden Unternehmers")'),
  nameAddressBuyer: ustg('§ 11 Abs 1 Z 3 lit b UStG ("den Namen und die Anschrift des Abnehmers der Lieferung oder des Empfängers der sonstigen Leistung")'),
  buyerVatId10000: ustg('§ 11 Abs 1 Z 3 lit b UStG ("Bei Rechnungen, deren Gesamtbetrag 10 000 Euro übersteigt, ist weiters die dem Leistungsempfänger vom Finanzamt erteilte Umsatzsteuer-Identifikationsnummer anzugeben")'),
  description: ustg('§ 11 Abs 1 Z 3 lit c UStG ("die Menge und die handelsübliche Bezeichnung der gelieferten Gegenstände oder die Art und den Umfang der sonstigen Leistung")'),
  serviceDate: ustg('§ 11 Abs 1 Z 3 lit d UStG ("den Tag der Lieferung oder der sonstigen Leistung oder den Zeitraum, über den sich die sonstige Leistung erstreckt")'),
  netAndRate: ustg('§ 11 Abs 1 Z 3 lit e UStG ("das Entgelt für die Lieferung oder sonstige Leistung (§ 4) und den anzuwendenden Steuersatz, im Falle einer Steuerbefreiung einen Hinweis, dass für diese Lieferung oder sonstige Leistung eine Steuerbefreiung gilt")'),
  issueDate: ustg('§ 11 Abs 1 Z 3 lit g UStG ("das Ausstellungsdatum")'),
  number: ustg('§ 11 Abs 1 Z 3 lit h UStG ("eine fortlaufende Nummer mit einer oder mehreren Zahlenreihen, die zur Identifizierung der Rechnung einmalig vergeben wird")'),
  sellerVatId: ustg('§ 11 Abs 1 Z 3 lit i UStG ("soweit der Unternehmer im Inland Lieferungen oder sonstige Leistungen erbringt, für die das Recht auf Vorsteuerabzug besteht, die dem Unternehmer vom Finanzamt erteilte Umsatzsteuer-Identifikationsnummer")'),
  deadline: ustg('§ 11 Abs 1 Z 1 UStG ("Der Unternehmer hat seiner Verpflichtung zur Rechnungsausstellung innerhalb von sechs Monaten nach Ausführung des Umsatzes nachzukommen.")'),
  deadlineEu: ustg('§ 11 Abs 1 Z 2 UStG ("spätestens am fünfzehnten Tag des Kalendermonates, der auf den Kalendermonat folgt, in dem die sonstige Leistung ausgeführt worden ist")'),
  recipientLiable: ustg('§ 11 Abs 1a UStG ("hat er in den Rechnungen die Umsatzsteuer-Identifikationsnummer des Leistungsempfängers anzugeben und auf die Steuerschuldnerschaft des Leistungsempfängers hinzuweisen. Die Vorschrift über den gesonderten Steuerausweis in einer Rechnung ist nicht anzuwenden.")'),
  recipientLiableEu: ustg('§ 11 Abs 1a UStG ("Dies gilt auch, wenn der Unternehmer Lieferungen oder sonstige Leistungen im übrigen Gemeinschaftsgebiet ausführt, für die eine Verpflichtung zur Rechnungsausstellung nach Abs. 1 besteht.")'),
  simplified: ustg('§ 11 Abs 6 UStG ("Bei Rechnungen, deren Gesamtbetrag 400 Euro nicht übersteigt oder die von einem Unternehmer ausgestellt werden, der die Steuerbefreiung in § 6 Abs. 1 Z 27 in Anspruch nimmt, genügen neben dem Ausstellungsdatum folgende Angaben")'),
  simplifiedExcluded: ustg('§ 11 Abs 6 UStG ("Besteht nach Abs. 1 eine Verpflichtung zur Rechnungsausstellung für im übrigen Gemeinschaftsgebiet ausgeführte Lieferungen und sonstige Leistungen, ist eine vereinfachte Rechnungsausstellung ausgeschlossen.")'),
  perRate: ustg('§ 11 Abs 5 UStG ("sind die Entgelte und Steuerbeträge nach Steuersätzen zu trennen")'),
  taxShownNotOwed: ustg('§ 11 Abs 12 UStG ("so schuldet er diesen Betrag auf Grund der Rechnung, ausgenommen er berichtigt die Rechnung")'),
  smallBusiness: ustg('§ 6 Abs 1 Z 27 UStG ("die Umsätze der Kleinunternehmer")', '6'),
  placeOfService: ustg('§ 3a Abs 6 UStG ("wird vorbehaltlich der Abs. 8 bis 16 und Art. 3a an dem Ort ausgeführt, von dem aus der Empfänger sein Unternehmen betreibt")', '3a'),
  retention: ustg('§ 11 Abs 2 UStG ("eine Durchschrift oder Abschrift anzufertigen und sieben Jahre aufzubewahren"); § 132 Abs 1 BAO (Frist läuft "vom Schluß des Kalenderjahres")'),
  rates: ustg('§ 10 Abs 1 UStG ("Die Steuer beträgt für jeden steuerpflichtigen Umsatz 20% der Bemessungsgrundlage"); ermäßigte Sätze: Abs 1a, 2, 3', '10'),
  intraCommunity: bmr('Art. 6 Abs 1 iVm Art. 7 Abs 1 BMR ("Steuerfrei sind die innergemeinschaftlichen Lieferungen"; Voraussetzungen Z 1 bis 5)'),
  intraCommunityInvoice: bmr('Art. 11 Abs 1 Z 1 und Abs 2 BMR (Rechnung "unter Hinweis auf die Steuerfreiheit", "die Umsatzsteuer-Identifikationsnummer des Unternehmers und die des Leistungsempfängers"; Frist: 15. des Folgemonats); Art. 11 Abs 5 BMR (keine vereinfachte Rechnung)'),
  advanceInvoice: ustg('§ 11 Abs 1 Z 4 UStG; UStR 2000 Rz 1523, 1524, 1526 (secondary page, not read at the source: ADR-0023 section "What the sources say"); nothing reviewed by a tax advisor'),
  electronic: ustg('§ 11 Abs 2 UStG ("Als Rechnung gilt auch eine elektronische Rechnung, sofern der Empfänger dieser Art der Rechnungsausstellung zustimmt.")'),
  /** Read at RIS on 2026-12-30, with § 1170a ABGB (Gesetzesnummer 10001622); not reviewed by a lawyer. */
  estimateGuaranteed: {
    citation: '§ 5 Abs 2 KSchG ("gilt dessen Richtigkeit als gewährleistet, wenn nicht das Gegenteil ausdrücklich erklärt ist"); Folge: § 1170a Abs 1 ABGB (kein höheres Entgelt, auch bei unvorhergesehenen Arbeiten)',
    url: KSCHG_URL('5'),
    checkedOn: '2026-12-30',
    reviewedByTaxAdvisor: false,
  },
} as const;

const NOT_VERIFIED: SourceRef = source(
  'Format der Umsatzsteuer-Identifikationsnummer: kein offizieller Text in dieser Sitzung geöffnet (WKO/USP nennen ATU und 8 Ziffern)',
  'https://www.usp.gv.at/themen/steuern-finanzen/umsatzsteuer-ueberblick/weitere-informationen-zur-umsatzsteuer/umsaetze-mit-auslandsbezug/umsatzsteuer-identifikationsnummer.html',
);

// --- helpers ---------------------------------------------------------------------------------------------------------

function assertKnown(on: IsoDate): void {
  if (on < KNOWLEDGE_FROM || on > KNOWLEDGE_UNTIL) throw new OutsideKnowledgeError('AT', on, KNOWLEDGE_FROM, KNOWLEDGE_UNTIL);
}

const isSmallBusiness = (context: InvoiceContext): boolean => context.sellerScheme === 'AT:small_business';
// Read at RIS (UStG 1994 consolidated text, Gesetzesnummer 10004873, opened 2026-12-03; not reviewed by a tax advisor):
// § 11 Abs 1a UStG ties the recipient's VAT ID and reverse-charge note to supplies in the rest of the Community
// ("im übrigen Gemeinschaftsgebiet"), not third-country services whose place of supply is outside the EU under § 3a Abs 6 UStG.
const hasEuReverseCharge = (document: InvoiceFacts): boolean =>
  document.lines.some((line) => line.taxCodeKey === AT_TAX_CODES.euB2bService);
// Art. 11 Abs 1 Z 1, Abs 2 and Abs 5 BMR: an intra-Community supply of goods names both VAT IDs and the exemption, and is never a simplified invoice.
const hasIntraCommunitySupply = (document: InvoiceFacts): boolean =>
  document.lines.some((line) => line.taxCodeKey === AT_TAX_CODES.intraCommunitySupply);

function addMonthsEnd(date: IsoDate, months: number): IsoDate {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

/** The 15th of the month after the date's month. */
function fifteenthOfNextMonth(date: IsoDate): IsoDate {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 15)).toISOString().slice(0, 10);
}

const blank = (value: string | undefined): boolean => value === undefined || value.trim() === '';

// --- simplified invoice ----------------------------------------------------------------------------------------------

/** § 11 Abs 6: 400 Euro (gross total, as the USP describes it) or a small business; not for supplies the recipient is liable for in another member state. */
export function simplified(document: InvoiceFacts, context: InvoiceContext): boolean {
  assertKnown(context.on);
  if (hasEuReverseCharge(document) || hasIntraCommunitySupply(document)) return false;
  return isSmallBusiness(context) || Math.abs(document.grossTotal) <= 400_00;
}

// --- notes -----------------------------------------------------------------------------------------------------------

const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const germanDate = (iso: IsoDate): string => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const englishDate = (iso: IsoDate): string => `${Number(iso.slice(8, 10))} ${MONTHS_EN[Number(iso.slice(5, 7)) - 1] ?? iso.slice(5, 7)} ${iso.slice(0, 4)}`;

function notesFor(document: InvoiceFacts, context: InvoiceContext): InvoiceNote[] {
  assertKnown(context.on);
  const notes: InvoiceNote[] = [];
  if (document.lines.some((line) => line.category === 'small_business')) {
    notes.push({
      key: NOTE_SMALL_BUSINESS,
      texts: text('Umsatzsteuerfrei aufgrund der Kleinunternehmerregelung.', 'Exempt from VAT under the small-business scheme.'),
      wordingNeedsReview: true,
      source: SRC.netAndRate,
    });
  }
  if (document.lines.some((line) => EXEMPT_INVOICE_CODES.includes(line.taxCodeKey))) {
    // § 11 Abs 1 Z 3 lit e UStG asks for a note that an exemption applies; the wording is MARIE's proposal (ADR-0046, Q-74).
    notes.push({
      key: NOTE_EXEMPTION,
      texts: text('Für diese Leistung gilt eine Steuerbefreiung nach § 6 Abs. 1 UStG.', 'A tax exemption under § 6 (1) of the Austrian VAT Act applies to this supply.'),
      wordingNeedsReview: true,
      source: SRC.netAndRate,
    });
  }
  if (hasIntraCommunitySupply(document)) {
    // Art. 11 Abs 1 Z 1 BMR asks for a reference to the exemption; the wording is MARIE's proposal (also the exemption reason BT-120 of the e-invoice).
    notes.push({
      key: NOTE_INTRA_COMMUNITY,
      texts: text(
        'Steuerfreie innergemeinschaftliche Lieferung gemäß Art. 6 Abs. 1 iVm Art. 7 Binnenmarktregelung (UStG Anhang).',
        'Tax-exempt intra-Community supply of goods under Art. 6 (1) in conjunction with Art. 7 of the Austrian Internal Market Regulation (annex to the VAT Act).',
      ),
      wordingNeedsReview: true,
      source: SRC.intraCommunityInvoice,
    });
  }
  if (document.replaces !== undefined) {
    // MARIE's proposal (ADR-0019); the law prescribes no wording. A corrected invoice is what the recipient is to rely on (§ 11 Abs 12 UStG).
    notes.push({
      key: NOTE_REPLACES_EARLIER,
      texts: {
        'de-AT': `Berichtigte Rechnung. Ersetzt die Fassung vom ${germanDate(document.replaces.issueDate)}.`,
        en: `Corrected invoice. Replaces the version of ${englishDate(document.replaces.issueDate)}.`,
      },
      wordingNeedsReview: true,
      source: SRC.taxShownNotOwed,
    });
  }
  if (hasEuReverseCharge(document)) {
    const vatId = document.buyer.vatId ?? '';
    notes.push({
      key: NOTE_RECIPIENT_LIABLE,
      texts: text(
        `Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge). USt-IdNr. des Leistungsempfängers: ${vatId}`,
        `Reverse charge: the recipient is liable for the VAT. Recipient's VAT ID: ${vatId}`,
      ),
      wordingNeedsReview: true,
      source: SRC.recipientLiable,
    });
  }
  return notes;
}

// --- validation ------------------------------------------------------------------------------------------------------

export function validateInvoice(document: InvoiceFacts, context: InvoiceContext): readonly InvoiceIssue[] {
  assertKnown(context.on);
  const issues: InvoiceIssue[] = [];
  const add = (severity: IssueSeverity, path: string, messageKey: string, message: LocalizedText, source: SourceRef): void => {
    issues.push({ severity, path, messageKey: `AT:invoice.${messageKey}`, message, source });
  };
  const reduced = simplified(document, context);
  const small = isSmallBusiness(context);
  const euCase = hasEuReverseCharge(document);
  const intraCase = hasIntraCommunitySupply(document);

  // lit a, c, d, e, g are needed in the full and in the simplified invoice alike (Abs 6).
  if (blank(document.seller.name) || blank(document.seller.address.line1) || blank(document.seller.address.city) || blank(document.seller.address.postCode)) {
    add('error', 'seller.address', 'seller_address_missing', text('Name und Anschrift des leistenden Unternehmers fehlen (Stammdaten der Organisation).', 'The name and address of the supplier are missing (organization profile).'), SRC.nameAddressSeller);
  }
  if (document.lines.length === 0) {
    add('error', 'lines', 'no_lines', text('Die Rechnung hat keine Position.', 'The invoice has no line.'), SRC.description);
  }
  document.lines.forEach((line, index) => {
    if (blank(line.description)) {
      add('error', `lines[${index}].description`, 'description_missing', text('Art und Umfang der Leistung fehlen.', 'The kind and scope of the supply are missing.'), SRC.description);
    }
    if (small && line.tax !== 0) {
      add('error', `lines[${index}].tax`, 'tax_shown_by_small_business', text('Ein Kleinunternehmer darf keine Umsatzsteuer ausweisen; ausgewiesene Steuer würde aufgrund der Rechnung geschuldet.', 'A small business must not show VAT; tax shown on an invoice is owed because of it.'), SRC.taxShownNotOwed);
    }
    if (line.taxCodeKey === AT_TAX_CODES.intraCommunitySupply && line.tax !== 0) {
      add('error', `lines[${index}].tax`, 'tax_shown_intra_community', text('Eine steuerfreie innergemeinschaftliche Lieferung darf keine Umsatzsteuer ausweisen.', 'An exempt intra-Community supply must not show VAT.'), SRC.intraCommunity);
    }
    if (line.category === 'outside_scope' && line.tax !== 0) {
      add('error', `lines[${index}].tax`, 'tax_shown_reverse_charge', text('Bei Steuerschuld des Leistungsempfängers darf keine Umsatzsteuer ausgewiesen werden.', 'No VAT may be shown when the recipient is liable.'), SRC.recipientLiable);
    }
  });
  const advance = document.kind === 'advance';
  if (advance && document.expectedSupply === undefined) {
    add('error', 'expectedSupply', 'advance_supply_missing', text('Die Anzahlungsrechnung nennt weder den voraussichtlichen Leistungszeitpunkt noch, dass keiner vereinbart ist.', 'The advance invoice names neither the expected time of supply nor that none is agreed.'), SRC.advanceInvoice);
  }
  if (document.kind === 'final') {
    for (const named of document.advances ?? []) {
      if (named.receivedGross === 0) {
        add('warning', `advance:${named.number}`, 'advance_not_paid', text(`Auf die Anzahlungsrechnung ${named.number} ist nichts eingegangen; sie wird mit der Schlussrechnung abgeschlossen, ohne dass etwas abgezogen wird.`, `Nothing was received on advance invoice ${named.number}; the final invoice settles it and takes nothing off.`), SRC.advanceInvoice);
      }
    }
  }
  const servicePeriodRequired = !(advance && document.expectedSupply === 'none_agreed');
  if (document.serviceFrom !== undefined && document.serviceTo !== undefined) {
    if (document.serviceTo < document.serviceFrom) {
      add('error', 'service', 'service_period_reversed', text('Das Leistungsende liegt vor dem Leistungsbeginn.', 'The service period ends before it starts.'), SRC.serviceDate);
    }
  } else if (servicePeriodRequired || document.serviceFrom !== undefined || document.serviceTo !== undefined) {
    add('error', 'service', 'service_date_missing', text('Leistungsdatum oder Leistungszeitraum fehlt.', 'The date or period of the supply is missing.'), SRC.serviceDate);
  }
  if (document.issueDate === undefined) {
    add('error', 'issueDate', 'issue_date_missing', text('Das Ausstellungsdatum fehlt.', 'The issue date is missing.'), SRC.issueDate);
  }

  if (!reduced) {
    // lit b: recipient name and address, in the full invoice.
    if (blank(document.buyer.name) || blank(document.buyer.address.line1) || blank(document.buyer.address.city) || blank(document.buyer.address.postCode)) {
      add('error', 'buyer.address', 'buyer_address_missing', text('Name und Anschrift des Leistungsempfängers fehlen.', 'The name and address of the recipient are missing.'), SRC.nameAddressBuyer);
    }
  }
  if (euCase) {
    if (blank(document.buyer.vatId)) {
      add('error', 'buyer.vatId', 'buyer_vat_id_missing_reverse_charge', text('Bei Steuerschuld des Leistungsempfängers ist dessen UID-Nummer anzugeben.', 'The recipient\'s VAT ID must be stated when the recipient is liable for the tax.'), SRC.recipientLiable);
    }
    if (document.buyer.address.countryCode === 'AT') {
      add('error', 'buyer.address', 'buyer_country_domestic', text('Der Empfänger sitzt im Inland; der Code „EU-Leistung“ passt nicht.', 'The recipient is domestic; the EU-service code does not fit.'), SRC.placeOfService);
    }
  } else if (intraCase) {
    // Art. 11 Abs 2 BMR: both VAT IDs on the invoice; Art. 7 Abs 1 Z 4: the recipient gave a VAT ID of another member state.
    if (blank(document.buyer.vatId)) {
      add('error', 'buyer.vatId', 'buyer_vat_id_missing_intra_community', text('Bei einer innergemeinschaftlichen Lieferung ist die UID-Nummer des Leistungsempfängers anzugeben (Art. 11 Abs. 2 BMR).', 'The recipient\'s VAT ID must be stated on an intra-Community supply of goods (Art. 11 (2) BMR).'), SRC.intraCommunityInvoice);
    }
    // The e-invoice needs the deliver-to country (BR-IC-12; MARIE takes the recipient's country), so it must be recorded.
    if (blank(document.buyer.address.countryCode)) {
      add('error', 'buyer.address', 'buyer_country_missing_intra_community', text('Bei einer innergemeinschaftlichen Lieferung ist das Land des Empfängers anzugeben.', 'The recipient\'s country must be stated on an intra-Community supply of goods.'), SRC.intraCommunityInvoice);
    }
    if (document.buyer.address.countryCode === 'AT') {
      add('error', 'buyer.address', 'buyer_country_domestic_supply', text('Der Empfänger sitzt im Inland; der Code „innergemeinschaftliche Lieferung“ passt nicht.', 'The recipient is domestic; the intra-Community supply code does not fit.'), SRC.intraCommunity);
    }
  } else if (!reduced && Math.abs(document.grossTotal) > 10_000_00 && document.buyer.isBusiness === true && blank(document.buyer.vatId)) {
    // The law demands the UID "die dem Leistungsempfänger ... erteilt" — MARIE cannot know whether the recipient has one.
    add('warning', 'buyer.vatId', 'buyer_vat_id_over_10000', text('Bei einem Gesamtbetrag über 10 000 Euro an einen Unternehmer ist dessen UID-Nummer anzugeben, sofern er eine hat.', 'For a total above 10,000 euro to a business, its VAT ID must be stated if it has one.'), SRC.buyerVatId10000);
  }

  // lit i: the supplier's own UID where the recipient may deduct input tax.
  const taxable = document.lines.some((line) => line.category === 'taxable');
  if (!small && taxable && blank(document.seller.vatId)) {
    add(document.buyer.isBusiness === true ? 'error' : 'warning', 'seller.vatId', 'seller_vat_id_missing', text('Die UID-Nummer des Unternehmers fehlt (Stammdaten der Organisation); sie ist anzugeben, wenn der Empfänger zum Vorsteuerabzug berechtigt ist.', 'The supplier\'s VAT ID is missing (organization profile); it is required where the recipient may deduct input tax.'), SRC.sellerVatId);
  }
  if (intraCase && blank(document.seller.vatId)) {
    add('error', 'seller.vatId', 'seller_vat_id_missing_intra_community', text('Bei einer innergemeinschaftlichen Lieferung ist die eigene UID-Nummer anzugeben (Art. 11 Abs. 2 BMR); sie fehlt in den Stammdaten der Organisation.', 'Your own VAT ID must be stated on an intra-Community supply of goods (Art. 11 (2) BMR); it is missing in the organization profile.'), SRC.intraCommunityInvoice);
  }
  if (euCase && blank(document.seller.vatId)) {
    add('warning', 'seller.vatId', 'seller_vat_id_missing_eu', text('Für Leistungen an EU-Unternehmer ist die eigene UID-Nummer üblich und für die Zusammenfassende Meldung nötig; sie fehlt.', 'Your own VAT ID is missing; it is normally needed for supplies to EU businesses.'), SRC.recipientLiableEu);
  }

  // Deadlines (informational; the document may be a late issue by choice).
  if (!advance && document.issueDate !== undefined && document.serviceTo !== undefined) {
    if (euCase && document.issueDate > fifteenthOfNextMonth(document.serviceTo)) {
      add('warning', 'issueDate', 'late_eu_invoice', text('Rechnungen über Leistungen im übrigen Gemeinschaftsgebiet sind spätestens am 15. des Folgemonats auszustellen.', 'Invoices for supplies in other member states are due by the 15th of the following month.'), SRC.deadlineEu);
    } else if (intraCase && document.issueDate > fifteenthOfNextMonth(document.serviceTo)) {
      add('warning', 'issueDate', 'late_intra_community_invoice', text('Rechnungen über innergemeinschaftliche Lieferungen sind spätestens am 15. des Folgemonats auszustellen (Art. 11 Abs. 1 BMR).', 'Invoices for intra-Community supplies of goods are due by the 15th of the following month (Art. 11 (1) BMR).'), SRC.intraCommunityInvoice);
    } else if (!euCase && !intraCase && document.issueDate > addMonthsEnd(document.serviceTo, 6)) {
      add('warning', 'issueDate', 'late_invoice', text('Die Rechnung wird später als sechs Monate nach der Leistung ausgestellt.', 'The invoice is issued more than six months after the supply.'), SRC.deadline);
    }
  }
  return issues;
}

// --- numbering -------------------------------------------------------------------------------------------------------

export function numbering(): NumberingConstraints {
  return {
    maxLength: 40,
    allowedCharacters: /^[A-Za-z0-9][A-Za-z0-9/._-]*$/,
    consecutiveWithinSeries: true,
    multipleSeriesAllowed: true,
    source: SRC.number,
  };
}

// --- resolver --------------------------------------------------------------------------------------------------------

const RATE_CODES: ReadonlyArray<{ key: string; from: IsoDate; label: LocalizedText }> = [
  { key: AT_TAX_CODES.standard, from: '2026-01-01', label: text('20 % Normalsteuersatz', '20% standard rate') },
  { key: AT_TAX_CODES.reduced13, from: '2026-01-01', label: text('13 % ermäßigter Satz', '13% reduced rate') },
  { key: AT_TAX_CODES.reduced10, from: '2026-01-01', label: text('10 % ermäßigter Satz', '10% reduced rate') },
  { key: AT_TAX_CODES.reduced49, from: '2026-07-01', label: text('4,9 % Sondersatz', '4.9% special rate') },
  { key: AT_TAX_CODES.special19, from: '2026-01-01', label: text('19 % Sondersatz', '19% special rate') },
];

function noSuggestion(de: string, en: string): TaxResolution {
  return { suggestions: [], noSuggestionReason: text(`Keine verifizierte Regel für diesen Fall: ${de} Wählen Sie den Steuercode von Hand.`, `No verified rule for this case: ${en} Choose the tax code by hand.`) };
}

export function resolveTax(context: SupplyContext): TaxResolution {
  assertKnown(context.supplyDate);
  const suggestion = (taxCodeKey: string, reason: LocalizedText, source: SourceRef, isDefault: boolean, noteKeys: readonly string[] = []): TaxSuggestion => ({
    taxCodeKey,
    reason,
    noteKeys,
    isDefault,
    source,
  });

  if (context.sellerScheme !== 'AT:standard' && context.sellerScheme !== 'AT:small_business') {
    return noSuggestion(`Das Steuerschema „${context.sellerScheme}“ ist dem Modul unbekannt.`, `the VAT scheme "${context.sellerScheme}" is unknown to the module.`);
  }
  if (context.sellerScheme === 'AT:small_business') {
    if (context.buyerCountry !== undefined && context.buyerCountry !== 'AT') {
      if (context.kind === 'goods') {
        return noSuggestion('Lieferungen von Gegenständen ins Ausland durch Kleinunternehmer.', 'cross-border supply of goods under the small-business scheme.');
      }
      // Read at RIS (UStG 1994, Gesetzesnummer 10004873, opened 2026-12-03; not reviewed by a tax advisor):
      // § 6 Abs 1 Z 27 counts taxable supplies under § 1 Abs 1 Z 1 and 2, while under § 3a Abs 6 UStG a B2B service
      // is supplied where the recipient runs the business (outside Austria, hence not taxable in Austria).
      // § 11 Abs 1a UStG (recipient's VAT ID and reverse-charge note for intra-Community supplies) applies to small businesses too.
      if (context.buyerIsBusiness) {
        if (EU_MEMBER_STATES.includes(context.buyerCountry)) {
          if (context.buyerHasVatId) {
            return {
              suggestions: [
                suggestion(
                  AT_TAX_CODES.euB2bService,
                  text('Sonstige Leistung an einen Unternehmer in einem anderen EU-Mitgliedstaat: Leistungsort ist der Sitz des Empfängers, der Empfänger schuldet die Steuer; Rechnung ohne Umsatzsteuer mit UID des Empfängers und Hinweis auf die Steuerschuldnerschaft.', 'Service to a business in another EU member state: the place of supply is the recipient\'s seat, the recipient owes the tax; invoice without VAT, with the recipient\'s VAT ID and a note on its liability.'),
                  SRC.placeOfService,
                  true,
                  [NOTE_RECIPIENT_LIABLE],
                ),
              ],
            };
          }
          return noSuggestion('Für einen Unternehmer in einem anderen EU-Staat fehlt die UID-Nummer.', 'the business customer in another EU state has no VAT ID on record. Add it to the contact.');
        }
        return noSuggestion('Sonstige Leistung an einen ausländischen Unternehmer: der Leistungsort liegt am Sitz des Empfängers; Kleinunternehmerbefreiung greift nicht pauschal.', 'service to a foreign business: the place of supply is the recipient\'s seat; the small-business exemption does not apply unconditionally.');
      }
    }
    return {
      suggestions: [
        suggestion(AT_TAX_CODES.smallBusiness, text('Kleinunternehmerregelung: die Umsätze sind steuerfrei, es wird keine Umsatzsteuer ausgewiesen.', 'Small-business scheme: the supplies are exempt, no VAT is shown.'), SRC.smallBusiness, true, [NOTE_SMALL_BUSINESS]),
      ],
    };
  }
  if (context.buyerCountry === undefined) {
    return noSuggestion('Das Land des Empfängers ist nicht erfasst.', 'the recipient\'s country is not recorded.');
  }
  if (context.buyerCountry === 'AT') {
    const rates = RATE_CODES.filter((code) => code.from <= context.supplyDate);
    return {
      suggestions: rates.map((code, index) =>
        suggestion(
          code.key,
          index === 0
            ? text('Inlandsleistung: Normalsteuersatz 20 %. Ein anderer Satz ist nur bei einer entsprechenden Leistung zu wählen.', 'Domestic supply: standard rate 20%. Choose another rate only for a supply that qualifies.')
            : text(`Alternative für Leistungen, die dem Satz unterliegen: ${code.label['de-AT']}.`, `Alternative for supplies subject to this rate: ${code.label['en']}.`),
          SRC.rates,
          index === 0,
        ),
      ),
    };
  }
  if (EU_MEMBER_STATES.includes(context.buyerCountry)) {
    if (context.kind === 'service' && context.buyerIsBusiness && context.buyerHasVatId) {
      return {
        suggestions: [
          suggestion(
            AT_TAX_CODES.euB2bService,
            text('Sonstige Leistung an einen Unternehmer in einem anderen EU-Mitgliedstaat: Leistungsort ist der Sitz des Empfängers, der Empfänger schuldet die Steuer; Rechnung ohne Umsatzsteuer mit UID des Empfängers und Hinweis auf die Steuerschuldnerschaft.', 'Service to a business in another EU member state: the place of supply is the recipient\'s seat, the recipient owes the tax; invoice without VAT, with the recipient\'s VAT ID and a note on its liability.'),
            SRC.placeOfService,
            true,
            [NOTE_RECIPIENT_LIABLE],
          ),
        ],
      };
    }
    if (context.kind === 'service' && context.buyerIsBusiness) {
      return noSuggestion('Für einen Unternehmer in einem anderen EU-Staat fehlt die UID-Nummer.', 'the business customer in another EU state has no VAT ID on record. Add it to the contact.');
    }
    if (context.kind === 'goods' && context.buyerIsBusiness && context.buyerHasVatId) {
      // Art. 6 Abs 1 and Art. 7 Abs 1 BMR (read at RIS on 2026-12-12). MARIE cannot check the transport to the other member state (Z 1), the proof, or the filing of the
      // recapitulative statement (Z 5, which MARIE builds as a list for typing in): the reason says so. Not reviewed by a tax advisor.
      return {
        suggestions: [
          suggestion(
            AT_TAX_CODES.intraCommunitySupply,
            text(
              'Lieferung von Gegenständen an einen Unternehmer in einem anderen EU-Mitgliedstaat: steuerfrei als innergemeinschaftliche Lieferung, wenn die Ware in diesen Staat befördert oder versendet wird, der Empfänger seine UID-Nummer mitgeteilt hat und die Zusammenfassende Meldung abgegeben wird. Beides, Beförderung und Nachweis, prüft MARIE nicht. Rechnung ohne Umsatzsteuer, mit beiden UID-Nummern und Hinweis auf die Steuerfreiheit.',
              'Supply of goods to a business in another EU member state: exempt as an intra-Community supply if the goods are transported to that state, the recipient gave its VAT ID and the recapitulative statement is filed. MARIE does not check the transport or the proof. Invoice without VAT, with both VAT IDs and a note on the exemption.',
            ),
            SRC.intraCommunity,
            true,
            [NOTE_INTRA_COMMUNITY],
          ),
        ],
      };
    }
    if (context.kind === 'goods' && context.buyerIsBusiness) return noSuggestion('Für einen Unternehmer in einem anderen EU-Staat fehlt die UID-Nummer; ohne sie ist die Lieferung nicht als innergemeinschaftliche Lieferung steuerfrei.', 'the business customer in another EU state has no VAT ID on record, and without it the supply is not an exempt intra-Community supply. Add it to the contact.');
    if (context.kind === 'goods') return noSuggestion('Lieferungen von Gegenständen in andere EU-Staaten.', 'goods supplied to other EU states.');
    return noSuggestion('Leistung an einen Nichtunternehmer (Privatkunden) in einem anderen EU-Staat.', 'service to a private customer in another EU state.');
  }
  return noSuggestion('Empfänger außerhalb der EU.', 'recipient outside the EU.');
}

// --- identifiers -----------------------------------------------------------------------------------------------------

const FORMAT_UNVERIFIED = text('Das Format wurde nicht an einer amtlichen Quelle geprüft; es ist nur ein Hinweis.', 'The format was not checked against an official source; this is only a hint.');

/**
 * Syntax only. No check digit is verified: no official source for the Austrian algorithm was found, and the formats
 * below come from non-official pages (WKO, USP summaries), so `formatVerified` is false and callers show hints.
 */
export function validateIdentifier(kind: IdentifierKind, value: string, country: string): IdentifierCheck {
  if (kind === 'vat_id') {
    const normalized = value.toUpperCase().replace(/[\s.-]/g, '');
    const prefix = country === 'GR' ? 'EL' : country;
    if (country === 'AT') {
      const valid = /^ATU\d{8}$/.test(normalized);
      return valid
        ? { valid, level: 'format', normalized, formatVerified: false }
        : { valid, level: 'format', formatVerified: false, message: text('Eine österreichische UID-Nummer lautet ATU und acht Ziffern.', 'An Austrian VAT ID is ATU followed by eight digits.') };
    }
    const general = /^[A-Z]{2}[A-Z0-9+*]{2,12}$/.test(normalized) && normalized.startsWith(prefix);
    return general
      ? { valid: true, level: 'format', normalized, formatVerified: false }
      : { valid: false, level: 'format', formatVerified: false, message: text(`Eine UID-Nummer beginnt mit dem Länderpräfix (${prefix}) und hat 2 bis 12 Zeichen.`, `A VAT ID starts with the country prefix (${prefix}) and has 2 to 12 more characters.`) };
  }
  const normalized = value.trim().replace(/\s+/g, ' ');
  const valid = /^[0-9A-Za-z][0-9A-Za-z /.-]{2,29}$/.test(normalized);
  return valid
    ? { valid, level: 'format', normalized, formatVerified: false, message: FORMAT_UNVERIFIED }
    : { valid, level: 'format', formatVerified: false, message: FORMAT_UNVERIFIED };
}

export { NOT_VERIFIED as identifierSourceNote };

// --- texts printed on the invoice ------------------------------------------------------------------------------------

const LABELS_DE: InvoiceLabelTable = {
  'title.invoice': 'Rechnung',
  'title.cancellation': 'Stornorechnung',
  'title.estimate': 'Angebot',
  estimateNumber: 'Angebotsnummer',
  estimateDate: 'Angebotsdatum',
  validUntil: 'Gültig bis',
  number: 'Rechnungsnummer',
  issueDate: 'Rechnungsdatum',
  serviceDate: 'Leistungsdatum',
  servicePeriod: 'Leistungszeitraum',
  dueDate: 'Zahlbar bis',
  customerVatId: 'UID Kunde',
  attention: 'z. Hd.',
  yourReference: 'Ihre Referenz',
  sellerVatId: 'UID',
  sellerTaxNumber: 'Steuernr.',
  position: 'Pos.',
  description: 'Bezeichnung',
  quantity: 'Menge',
  unit: 'Einheit',
  unitPrice: 'Einzelpreis',
  discount: 'Rabatt',
  vatRate: 'USt',
  amount: 'Betrag',
  lineTotal: 'Gesamtpreis',
  net: 'Nettobetrag',
  vat: 'Umsatzsteuer',
  gross: 'Bruttobetrag',
  total: 'Gesamtbetrag',
  netByRate: 'Entgelt',
  paymentTerms: 'Zahlungsbedingungen',
  iban: 'IBAN',
  bic: 'BIC',
  accountHolder: 'Kontoinhaber',
  bank: 'Bankverbindung',
  paymentReference: 'Zahlungsreferenz',
  page: 'Seite',
  carriedForward: 'Übertrag',
  carriedOver: 'Übertrag von Seite',
  cancelsInvoice: 'Storno zu Rechnung',
  companyRegister: 'Firmenbuchnr.',
  phone: 'Tel.',
  email: 'E-Mail',
  web: 'Web',
  draft: 'ENTWURF',
  reference: 'Bezug',
  'unit.piece': 'Stk.',
  'unit.hour': 'Std.',
  'unit.day': 'Tag(e)',
  'unit.month': 'Monat(e)',
  'unit.flat': 'pauschal',
  'unit.km': 'km',
  'unit.set': 'Set',
  'unit.minute': 'Min.',
  'unit.week': 'Woche(n)',
  'unit.year': 'Jahr(e)',
  'unit.m': 'm',
  'unit.lfm': 'lfm',
  'unit.m2': 'm²',
  'unit.m3': 'm³',
  'unit.g': 'g',
  'unit.kg': 'kg',
  'unit.t': 't',
  'unit.l': 'l',
  priceNet: 'Preise netto',
  priceGross: 'Preise brutto',
  issuedAs: 'Ausgestellt als',
  'title.advance': 'Anzahlungsrechnung',
  'title.final': 'Schlussrechnung',
  expectedSupply: 'Voraussichtliche Leistung',
  noSupplyTimeAgreed: 'Ein Zeitpunkt der Leistung ist nicht vereinbart.',
  deductionsHeading: 'Abzug erhaltener Anzahlungen',
  advanceInvoice: 'Anzahlungsrechnung',
  deductedTotal: 'Abzüglich erhaltener Anzahlungen (brutto)',
  linesTotal: 'Summe der Positionen (netto)',
  netAfterDiscount: 'Nettobetrag nach Rabatt',
  scanToPay: 'Zahlen mit Code',
  amountDue: 'Noch zu zahlen',
};

const LABELS_EN: InvoiceLabelTable = {
  'title.invoice': 'Invoice',
  'title.cancellation': 'Cancellation invoice',
  'title.estimate': 'Estimate',
  estimateNumber: 'Estimate no.',
  estimateDate: 'Estimate date',
  validUntil: 'Valid until',
  number: 'Invoice no.',
  issueDate: 'Invoice date',
  serviceDate: 'Date of supply',
  servicePeriod: 'Service period',
  dueDate: 'Due date',
  customerVatId: 'Customer VAT ID',
  attention: 'Attn.',
  yourReference: 'Your reference',
  sellerVatId: 'VAT ID',
  sellerTaxNumber: 'Tax no.',
  position: 'No.',
  description: 'Description',
  quantity: 'Qty',
  unit: 'Unit',
  unitPrice: 'Unit price',
  discount: 'Discount',
  vatRate: 'VAT',
  amount: 'Amount',
  lineTotal: 'Total price',
  net: 'Net amount',
  vat: 'VAT',
  gross: 'Gross amount',
  total: 'Total',
  netByRate: 'Net',
  paymentTerms: 'Payment terms',
  iban: 'IBAN',
  bic: 'BIC',
  accountHolder: 'Account holder',
  bank: 'Bank details',
  paymentReference: 'Payment reference',
  page: 'Page',
  carriedForward: 'Carried forward',
  carriedOver: 'Brought forward from page',
  cancelsInvoice: 'Cancels invoice',
  companyRegister: 'Company register no.',
  phone: 'Tel.',
  email: 'Email',
  web: 'Web',
  draft: 'DRAFT',
  reference: 'Reference',
  'unit.piece': 'pcs',
  'unit.hour': 'h',
  'unit.day': 'day(s)',
  'unit.month': 'month(s)',
  'unit.flat': 'flat',
  'unit.km': 'km',
  'unit.set': 'set',
  'unit.minute': 'min',
  'unit.week': 'week(s)',
  'unit.year': 'year(s)',
  'unit.m': 'm',
  'unit.lfm': 'lin. m',
  'unit.m2': 'm²',
  'unit.m3': 'm³',
  'unit.g': 'g',
  'unit.kg': 'kg',
  'unit.t': 't',
  'unit.l': 'l',
  priceNet: 'Prices net',
  priceGross: 'Prices gross',
  issuedAs: 'Issued as',
  'title.advance': 'Advance invoice',
  'title.final': 'Final invoice',
  expectedSupply: 'Expected supply',
  noSupplyTimeAgreed: 'No time of supply has been agreed.',
  deductionsHeading: 'Deduction of advance payments received',
  advanceInvoice: 'Advance invoice',
  deductedTotal: 'Less advance payments received (gross)',
  linesTotal: 'Sum of the lines (net)',
  netAfterDiscount: 'Net amount after discount',
  scanToPay: 'Scan to pay',
  amountDue: 'Amount due',
};

export function invoiceLabels(locale: string): InvoiceLabelTable {
  return locale === 'en' ? LABELS_EN : LABELS_DE;
}

/** Advance and final invoices (ADR-0023): written for taxation by received payments only; for taxation by agreed consideration the module refuses until that case is researched. */
export function advanceFinalSupport(context: InvoiceContext): AdvanceFinalSupport {
  assertKnown(context.on);
  if (context.vatBasis === 'cash') return { supported: true };
  return {
    supported: false,
    reason: text(
      'Anzahlungs- und Schlussrechnungen sind für die Besteuerung nach vereinnahmten Entgelten vorgesehen; für die Besteuerung nach vereinbarten Entgelten ist der Fall noch nicht untersucht (ADR-0023).',
      'Advance and final invoices are written for taxation by received payments; for taxation by agreed consideration the case has not been researched yet (ADR-0023).',
    ),
  };
}

/**
 * The statements of the business that must stand on the first page of an outgoing document (ADR-0050, section 3):
 *   - name and address of the business: § 11 Abs 1 Z 3 lit a UStG 1994;
 *   - the VAT id, when the business has one: § 11 Abs 1 Z 3 lit i UStG 1994 (the tax number is not asked for here);
 *   - the register number, when the profile holds one: § 14 Abs 1 UGB (Firmenbuchnummer, with Firma, Rechtsform, Sitz and Gericht).
 * Read at RIS, version of 2026-12-11; not reviewed by a tax advisor. § 63 GewO (Standort of a trade) was not read for this.
 */
function requiredSellerStatements(seller: SellerStatementFacts): readonly RequiredSellerStatement[] {
  const present = (value: string | null): boolean => value !== null && value.trim() !== '';
  return ['name', 'address', ...(present(seller.vatId) ? (['vatId'] as const) : []), ...(present(seller.companyRegisterNumber) ? (['companyRegister'] as const) : [])];
}

/** Words that say the price of an estimate is not guaranteed. "Ohne Gewährleistung" is about defects, and "freibleibend" about the offer, so neither counts. */
const NON_BINDING = /(?<!\bnicht )unverbindlich|\bnicht verbindlich|\bohne gewähr(?!leistung)|\bnon-?\s?binding|\bnot binding|\bwithout guarantee/iu;

/**
 * Towards a consumer a cost estimate counts as guaranteed unless the opposite is expressly declared. MARIE only looks for the words; whether a sentence is enough, and
 * whether an "Angebot" is a "Kostenvoranschlag" at all, it cannot tell. So this is a warning: who wants to guarantee the price acknowledges it.
 */
export function validateEstimate(estimate: EstimateFacts): readonly InvoiceIssue[] {
  if (estimate.buyerIsBusiness || estimate.texts.some((printed) => NON_BINDING.test(printed.normalize('NFC')))) return [];
  return [
    {
      severity: 'warning',
      path: 'footerText',
      messageKey: 'AT:estimate.consumer_without_non_binding',
      message: text(
        'Dieses Angebot geht an eine Privatperson und nennt sich nirgends „unverbindlich“. Ein Kostenvoranschlag gilt dann als garantiert: Wird die Arbeit teurer, können Sie nicht mehr verlangen. Soll der Preis nicht garantiert sein, schreiben Sie das ausdrücklich dazu, etwa in den Schlusstext. Wollen Sie ihn garantieren, bestätigen Sie den Hinweis.',
        'This estimate goes to a private person and nowhere says that it is non-binding. A cost estimate then counts as guaranteed: if the work costs more, you cannot charge more. If the price is not meant to be guaranteed, say so expressly, for example in the closing text. If you want to guarantee it, acknowledge this warning.',
      ),
      source: SRC.estimateGuaranteed,
    },
  ];
}

export const invoiceRules = {
  advanceFinalSupport,
  requiredSellerStatements,
  defaultIncomeAccount: (_schemeKey: string, kind: SupplyKind): string | undefined => (kind === 'service' ? 'AT:ea.revenue_services' : undefined),
  validate: validateInvoice,
  validateEstimate,
  requiredNotes: notesFor,
  simplified,
  numbering,
};

export const invoiceRetentionSource = SRC.retention;
export const electronicInvoiceSource = SRC.electronic;
export const perRateSource = SRC.perRate;
export const simplifiedExclusionSource = SRC.simplifiedExcluded;
export { SRC as invoiceSources };
