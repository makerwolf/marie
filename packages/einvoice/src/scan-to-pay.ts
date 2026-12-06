/**
 * ScanToPay (ADR-0039): the payload of the EPC/PSA "BCD" QR code (version 002, UTF-8, SCT) that a banking app reads as
 * a SEPA credit transfer, and the module matrix of the code. Pure functions; nothing here reads the clock.
 *
 * Source: PSA Payment Services Austria, "Application of QR-Code for initiating of credit transfers", version 3.0
 * (the EPC text itself was not read). One element per line, no line ending after the last filled element, empty
 * elements stay as empty lines; at most 331 bytes; error correction level M; QR version at most 13.
 */
import qrcode from 'qrcode-generator';

export const SCAN_TO_PAY_MAX_BYTES = 331;
export const SCAN_TO_PAY_MAX_VERSION = 13;
const NAME_MAX = 70;
const MAX_MINOR = 99_999_999_999; // 999999999.99

export class ScanToPayError extends RangeError {
  constructor(
    readonly code: 'currency' | 'amount' | 'iban' | 'text' | 'too_long' | 'version',
    message: string,
  ) {
    super(message);
    this.name = 'ScanToPayError';
  }
}

export interface ScanToPayInput {
  /** Account holder of the profile, else the organization's name; cut at 70 characters. */
  readonly name: string;
  readonly iban: string;
  /** Only when the profile has one; empty otherwise. */
  readonly bic?: string | undefined;
  /** The amount to pay in minor units. */
  readonly amountMinor: number;
  readonly currency: string;
  /** Unstructured remittance information: the invoice number. */
  readonly remittance: string;
}

/** `EUR` followed by the amount: dot as decimal sign, no leading zeros, no trailing zeros (`EUR184.6`, `EUR184`, `EUR0.05`). */
export function formatScanToPayAmount(amountMinor: number): string {
  const whole = Math.trunc(amountMinor / 100);
  const cents = amountMinor % 100;
  const fraction = cents === 0 ? '' : `.${String(cents).padStart(2, '0').replace(/0$/, '')}`;
  return `EUR${whole}${fraction}`;
}

const cut = (value: string, max: number): string => Array.from(value).slice(0, max).join('');

/** The text of the code. Throws a `ScanToPayError` when no valid code can be made. */
export function scanToPayPayload(input: ScanToPayInput): string {
  if (input.currency !== 'EUR') throw new ScanToPayError('currency', 'The payment code is for euro amounts only.');
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0 || input.amountMinor > MAX_MINOR) {
    throw new ScanToPayError('amount', 'The amount must be above 0 and at most 999999999.99.');
  }
  const iban = input.iban.replace(/\s+/gu, '').toUpperCase();
  if (iban === '' || iban.length > 34) throw new ScanToPayError('iban', 'The IBAN is missing or longer than 34 characters.');
  const bic = (input.bic ?? '').replace(/\s+/gu, '').toUpperCase();
  if (bic !== '' && bic.length !== 8 && bic.length !== 11) throw new ScanToPayError('iban', 'The BIC has 8 or 11 characters.');
  const name = cut(input.name.replace(/[\r\n]+/gu, ' ').trim(), NAME_MAX);
  if (name === '') throw new ScanToPayError('text', 'The receiver name is empty.');
  const remittance = input.remittance.replace(/[\r\n]+/gu, ' ').trim();
  if (remittance === '' || Array.from(remittance).length > 140) throw new ScanToPayError('text', 'The remittance text is empty or longer than 140 characters.');
  // BCD, version, coding (1 = UTF-8), function, BIC, name, IBAN, amount, purpose code, structured reference, text. No display note.
  const payload = ['BCD', '002', '1', 'SCT', bic, name, iban, formatScanToPayAmount(input.amountMinor), '', '', remittance].join('\n');
  if (Buffer.byteLength(payload, 'utf8') > SCAN_TO_PAY_MAX_BYTES) throw new ScanToPayError('too_long', `The payload is longer than ${SCAN_TO_PAY_MAX_BYTES} bytes.`);
  return payload;
}

/** The QR matrix (row-major, true = dark), error correction level M, at most version 13. */
export function scanToPayMatrix(payload: string): boolean[][] {
  qrcode.stringToBytes = (value: string): number[] => Array.from(Buffer.from(value, 'utf8'));
  const code = qrcode(0, 'M');
  code.addData(payload, 'Byte');
  code.make();
  const count = code.getModuleCount();
  if ((count - 17) / 4 > SCAN_TO_PAY_MAX_VERSION) throw new ScanToPayError('version', 'The code would be larger than QR version 13.');
  const rows: boolean[][] = [];
  for (let row = 0; row < count; row += 1) {
    const cells: boolean[] = [];
    for (let column = 0; column < count; column += 1) cells.push(code.isDark(row, column));
    rows.push(cells);
  }
  return rows;
}
