/**
 * The part of the EN 16931 semantic model that MARIE writes. Field comments
 * give the business term (BT) or group (BG) of the standard.
 *
 * Amounts are integer minor units; quantities are integer thousandths, so
 * 1.5 hours is 1500. No floating-point arithmetic happens on either.
 */

/** `YYYY-MM-DD`. */
export type IsoDate = string;

/**
 * VAT category (UNCL 5305 subset): S standard rate, AE reverse charge,
 * E exempt, K intra-community supply, G export, O outside scope.
 */
export type VatCategory = 'S' | 'AE' | 'E' | 'K' | 'G' | 'O';

export interface PostalAddress {
  readonly line1: string;
  readonly line2?: string;
  readonly postCode: string;
  readonly city: string;
  /** ISO 3166-1 alpha-2 (BT-40, BT-55). */
  readonly countryCode: string;
}

export interface Party {
  /** BT-27, BT-44. */
  readonly name: string;
  readonly address: PostalAddress;
  /**
   * BT-29, BT-46: an identifier of the party. EN 16931 requires a seller
   * without VAT ID and without legal registration number to have one (rule
   * BR-CO-26); the tax number can serve.
   */
  readonly identifier?: string;
  /** BT-31, BT-48, with country prefix. */
  readonly vatId?: string;
  /**
   * BT-32, the seller's local tax registration number. EN 16931 requires it
   * (rules BR-CO-26, BR-E-02) when a seller has no VAT ID, as is usual for an
   * Austrian small business.
   */
  readonly taxNumber?: string;
  /** BT-34, BT-49: an e-mail address (scheme EM). */
  readonly email?: string;
  /** BT-34, BT-49 with another scheme of the EAS list (or EM); takes the place of `email`. */
  readonly electronicAddress?: { readonly address: string; readonly scheme: string };
  /** BG-6 (seller), BG-9 (buyer): whom to ask about the invoice. */
  readonly contact?: PartyContact;
}

export interface PartyContact {
  /** BT-41, BT-56: the person. */
  readonly personName?: string;
  /** BT-41, BT-56: the department, where no person is named. */
  readonly departmentName?: string;
  /** BT-42, BT-57. */
  readonly phone?: string;
  /** BT-43, BT-58. */
  readonly email?: string;
}

export interface InvoiceLine {
  /** BT-126. */
  readonly id: string;
  /** BT-153. */
  readonly name: string;
  /** BT-154. */
  readonly description?: string;
  /** BT-129 in thousandths. */
  readonly quantityMilli: number;
  /** BT-130, UN/ECE Recommendation 20, e.g. `HUR` hour, `C62` piece, `DAY`. */
  readonly unitCode: string;
  /** BG-32: properties of the item, each a name (BT-160) and a value (BT-161). */
  readonly properties?: readonly { readonly name: string; readonly value: string }[];
  /** BT-146 in minor units. */
  readonly unitPrice: number;
  /** BT-151. */
  readonly vatCategory: VatCategory;
  /** BT-152 in basis points; 0 for categories without tax. */
  readonly vatRate: number;
  /** BG-27 (BT-136): a discount on the line as an absolute amount in minor units, positive. Reduces the line net. */
  readonly allowance?: number;
}

/** BG-20: a discount on the whole document, one per VAT category and rate. */
export interface DocumentAllowance {
  /** BT-92, positive (negative on a credit note that mirrors an invoice with a discount, as its lines do). */
  readonly amount: number;
  /** BT-93: the amount the percentage is taken from. */
  readonly baseAmount?: number;
  /** BT-94 in basis points: 1000 is 10 %. */
  readonly percentBp?: number;
  /** BT-95. */
  readonly vatCategory: VatCategory;
  /** BT-96 in basis points; 0 for categories without tax. */
  readonly vatRate: number;
  /** BT-97. */
  readonly reason: string;
}

export interface Invoice {
  /** BT-1. */
  readonly number: string;
  /** BT-3: 380 invoice, 381 credit note, 384 corrected invoice, 386 prepayment (advance) invoice. */
  readonly typeCode: '380' | '381' | '384' | '386';
  /** BT-2. */
  readonly issueDate: IsoDate;
  /** BT-72. Absent: no time of supply is stated (an advance invoice with no agreed time of supply). */
  readonly deliveryDate?: IsoDate;
  /** BG-14: the service period, when it is longer than a day. */
  readonly servicePeriod?: { readonly from: IsoDate; readonly to: IsoDate };
  /** BG-3: the invoice this one corrects or cancels (BT-25, BT-26). */
  readonly precedingInvoice?: { readonly number: string; readonly issueDate: IsoDate };
  /** BG-3 repeated: the advance invoices a final invoice deducts, in order (BT-25, BT-26). Written after `precedingInvoice`. */
  readonly precedingInvoices?: readonly { readonly number: string; readonly issueDate: IsoDate }[];
  /** BT-113: the amount already paid (the gross total of the advance payments a final invoice deducts). BT-115 is the total less this. */
  readonly prepaidAmount?: number;
  /** BT-9. */
  readonly dueDate?: IsoDate;
  /** BT-5. */
  readonly currency: string;
  /** BT-10. */
  readonly buyerReference?: string;
  /** BT-22. */
  readonly notes?: readonly string[];
  /** BG-4. */
  readonly seller: Party;
  /** BG-7. */
  readonly buyer: Party;
  /** BT-84. */
  readonly iban?: string;
  /** BT-83. */
  readonly paymentReference?: string;
  /** BT-20. */
  readonly paymentTerms?: string;
  /** BT-120, required for every category except S. */
  readonly exemptionReasons?: Partial<Record<VatCategory, string>>;
  /** BG-25. */
  readonly lines: readonly InvoiceLine[];
  /** BG-20: the discounts on the whole document, one per VAT category and rate that a line uses. They reduce the VAT basis of their group (BT-116). */
  readonly documentAllowances?: readonly DocumentAllowance[];
}

export interface VatBreakdown {
  readonly category: VatCategory;
  readonly rate: number;
  /** BT-116. */
  readonly basis: number;
  /** BT-117. */
  readonly tax: number;
  readonly exemptionReason?: string;
}

export interface InvoiceTotals {
  readonly lineNets: readonly number[];
  /** BT-106. */
  readonly lineTotal: number;
  /** BT-107: the sum of the document level allowances (0 without any). */
  readonly allowanceTotal: number;
  /** BT-109. */
  readonly taxBasisTotal: number;
  /** BT-110. */
  readonly taxTotal: number;
  /** BT-112. */
  readonly grandTotal: number;
  /** BT-113 (0 when the invoice has no prepaid amount). */
  readonly prepaid: number;
  /** BT-115: the total with VAT less the prepaid amount (BR-CO-16). */
  readonly duePayable: number;
  readonly vatBreakdown: readonly VatBreakdown[];
}

/** Integer division rounding half away from zero. */
function divRound(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = (2n * n + d) / (2n * d);
  return negative ? -q : q;
}

function assertInteger(value: number, what: string): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${what} must be a safe integer, got ${value}.`);
}

/** BT-131: quantity times unit price, rounded to the minor unit, less the line allowance. */
export function lineNet(line: InvoiceLine): number {
  assertInteger(line.quantityMilli, 'quantityMilli');
  assertInteger(line.unitPrice, 'unitPrice');
  const allowance = line.allowance ?? 0;
  assertInteger(allowance, 'allowance');
  return Number(divRound(BigInt(line.quantityMilli) * BigInt(line.unitPrice), 1000n)) - allowance;
}

/**
 * Totals as EN 16931 defines them: tax is computed per VAT category and rate
 * on the sum of the line amounts (BR-CO-17), not per line.
 */
export function computeTotals(invoice: Invoice): InvoiceTotals {
  if (invoice.lines.length === 0) throw new RangeError('An invoice needs at least one line (BR-16).');

  const lineNets = invoice.lines.map(lineNet);
  const groups = new Map<string, { category: VatCategory; rate: number; basis: number }>();
  invoice.lines.forEach((line, index) => {
    assertInteger(line.vatRate, 'vatRate');
    if (line.vatCategory !== 'S' && line.vatRate !== 0) {
      throw new RangeError(`VAT category ${line.vatCategory} must have rate 0.`);
    }
    const key = `${line.vatCategory}|${line.vatRate}`;
    const group = groups.get(key) ?? { category: line.vatCategory, rate: line.vatRate, basis: 0 };
    group.basis += lineNets[index] ?? 0;
    groups.set(key, group);
  });

  for (const allowance of invoice.documentAllowances ?? []) {
    assertInteger(allowance.amount, 'document allowance');
    const group = groups.get(`${allowance.vatCategory}|${allowance.vatRate}`);
    if (group === undefined) throw new RangeError(`A document allowance names VAT category ${allowance.vatCategory} at ${allowance.vatRate}, which no line uses (BR-32, BR-DEC).`);
    group.basis -= allowance.amount;
  }

  const vatBreakdown = [...groups.values()].map((group): VatBreakdown => {
    const tax = Number(divRound(BigInt(group.basis) * BigInt(group.rate), 10000n));
    const reason = invoice.exemptionReasons?.[group.category];
    if (group.category !== 'S' && reason === undefined) {
      throw new RangeError(`VAT category ${group.category} needs an exemption reason.`);
    }
    return { ...group, tax, ...(reason !== undefined && group.category !== 'S' && { exemptionReason: reason }) };
  });

  const lineTotal = lineNets.reduce((sum, net) => sum + net, 0);
  const allowanceTotal = (invoice.documentAllowances ?? []).reduce((sum, allowance) => sum + allowance.amount, 0);
  const taxTotal = vatBreakdown.reduce((sum, group) => sum + group.tax, 0);
  const taxBasisTotal = lineTotal - allowanceTotal;
  const grandTotal = taxBasisTotal + taxTotal;
  const prepaid = invoice.prepaidAmount ?? 0;
  assertInteger(prepaid, 'prepaidAmount');
  return { lineNets, lineTotal, allowanceTotal, taxBasisTotal, taxTotal, grandTotal, prepaid, duePayable: grandTotal - prepaid, vatBreakdown };
}

/** Minor units as a decimal string with two places: 12345 becomes `123.45`. */
export function formatAmount(minor: number): string {
  assertInteger(minor, 'amount');
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Thousandths as a decimal string without trailing zeros: 1500 becomes `1.5`. */
export function formatQuantity(milli: number): string {
  assertInteger(milli, 'quantity');
  const sign = milli < 0 ? '-' : '';
  const abs = Math.abs(milli);
  const fraction = String(abs % 1000).padStart(3, '0').replace(/0+$/, '');
  return `${sign}${Math.trunc(abs / 1000)}${fraction === '' ? '' : `.${fraction}`}`;
}

/** Basis points as a percentage string: 2000 becomes `20`, 490 becomes `4.9`. */
export function formatRate(basisPoints: number): string {
  assertInteger(basisPoints, 'rate');
  const fraction = String(basisPoints % 100).padStart(2, '0').replace(/0+$/, '');
  return `${Math.trunc(basisPoints / 100)}${fraction === '' ? '' : `.${fraction}`}`;
}

/**
 * Whether recipients in a country may demand XRechnung, which refuses a file without an electronic address of the buyer and a buyer reference (ADR-0071).
 * Germany only; the knowledge about the format lives here, not in the country-neutral packages.
 */
export const mayDemandXRechnung = (buyerCountry: string): boolean => buyerCountry === 'DE';
