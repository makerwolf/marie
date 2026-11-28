/** The default subject and text of the e-mail that carries an issued document, per document type and language. Plain text. */
import type { DocumentType, Language } from './repository.js';

export interface MailTemplateInput {
  readonly type: DocumentType;
  readonly language: Language;
  readonly number: string;
  readonly issueDate: string;
  /** Gross total in minor units. */
  readonly total: number;
  readonly currency: string;
  readonly dueDate: string | null;
  readonly validUntil: string | null;
  readonly organizationName: string;
}

const LOCALES: Readonly<Record<Language, string>> = { 'de-AT': 'de-AT', en: 'en-GB' };

function money(minor: number, currency: string, language: Language): string {
  return new Intl.NumberFormat(LOCALES[language], { style: 'currency', currency }).format(minor / 100);
}

function day(isoDate: string, language: Language): string {
  return new Intl.DateTimeFormat(LOCALES[language], { day: language === 'en' ? 'numeric' : '2-digit', month: language === 'en' ? 'long' : '2-digit', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${isoDate}T12:00:00Z`));
}

export function defaultMail(input: MailTemplateInput): { subject: string; body: string } {
  const { language, number, organizationName: organization } = input;
  const total = money(input.total, input.currency, language);
  const date = day(input.issueDate, language);
  if (language === 'en') {
    const kind = input.type === 'estimate' ? 'Estimate' : input.type === 'cancellation' ? 'Cancellation' : 'Invoice';
    const lines = [`Dear Sir or Madam,`, '', `please find attached ${kind.toLowerCase()} ${number} dated ${date}, total ${total}.`];
    if (input.type === 'estimate' && input.validUntil !== null) lines.push(`The estimate is valid until ${day(input.validUntil, language)}.`);
    if (input.type === 'invoice' && input.dueDate !== null) lines.push(`Please pay by ${day(input.dueDate, language)}.`);
    lines.push('', 'Kind regards', organization);
    return { subject: `${kind} ${number} from ${organization}`, body: lines.join('\n') };
  }
  const kind = input.type === 'estimate' ? 'Angebot' : input.type === 'cancellation' ? 'Stornorechnung' : 'Rechnung';
  const lines = ['Sehr geehrte Damen und Herren,', '', `anbei erhalten Sie ${input.type === 'estimate' ? 'das Angebot' : input.type === 'cancellation' ? 'die Stornorechnung' : 'die Rechnung'} ${number} vom ${date} über ${total}.`];
  if (input.type === 'estimate' && input.validUntil !== null) lines.push(`Das Angebot gilt bis ${day(input.validUntil, language)}.`);
  if (input.type === 'invoice' && input.dueDate !== null) lines.push(`Bitte überweisen Sie den Betrag bis ${day(input.dueDate, language)}.`);
  lines.push('', 'Mit freundlichen Grüßen', organization);
  return { subject: `${kind} ${number} von ${organization}`, body: lines.join('\n') };
}
