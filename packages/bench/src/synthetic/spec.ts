import type { Party } from './identity.js';
import type { ServicePeriod } from '../schema.js';

export type Language = 'de' | 'en';
export type DateStyle = 'dot' | 'iso' | 'slash';

export interface InvoiceLine {
  readonly description: string;
  readonly quantity: number;
  /** Net unit price in minor units; negative on credit notes. */
  readonly unitPrice: number;
  readonly rateBp: number;
}

export interface InvoiceSpec {
  readonly family: 'invoice';
  readonly language: Language;
  readonly kind: 'invoice' | 'credit_note';
  readonly headerAlign: 'left' | 'right';
  readonly accent: string;
  readonly dateStyle: DateStyle;
  /** 0 or 1: which wording of the labels is used. */
  readonly labelVariant: 0 | 1;
  readonly supplier: Party;
  readonly customer: Party;
  readonly number: string;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly servicePeriod: ServicePeriod | null;
  readonly currency: string;
  readonly lines: readonly InvoiceLine[];
  readonly iban: string | null;
  readonly paymentReference: string | null;
  /** Free text printed under the totals, e.g. the reverse-charge note. */
  readonly notes: readonly string[];
  /** Print the customer's VAT ID. */
  readonly showCustomerVatId: boolean;
}

export interface TillLine {
  readonly description: string;
  readonly quantity: number;
  /** Gross unit price in minor units. */
  readonly unitPrice: number;
  readonly rateBp: number;
}

export interface TillSpec {
  readonly family: 'till';
  readonly supplier: Party;
  readonly receiptNumber: string | null;
  readonly issueDate: string;
  readonly time: string;
  readonly currency: string;
  readonly lines: readonly TillLine[];
  readonly payment: 'cash' | 'card';
  readonly dateStyle: DateStyle;
}

export type RenderSpec = InvoiceSpec | TillSpec;
