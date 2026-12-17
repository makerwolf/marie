/** The legal forms of companies, as documents write them. A form ends the name. */
export const LEGAL_FORM = /(?:^|[\s(])(?:GmbH(?:\s*&\s*Co\.?\s*KG)?|Ges\.?\s?m\.?\s?b\.?\s?H\.?|e\.\s?U\.|e\.\s?V\.|KG|OG|AG|SE|UG(?:\s*\(haftungsbeschr(?:ä|ae)nkt\))?|Ltd\.?|Limited|LLC|Inc\.?|Corp\.?|S\.\s?à\.\s?r\.\s?l\.?|S\.\s?A\.\s?R\.\s?L\.?|SARL|SAS|S\.A\.|B\.V\.|N\.V\.|s\.r\.o\.|sp\.\s?z\s?o\.o\.|Kft\.?|S\.r\.l\.|S\.L\.)(?=$|[\s,;.)|])/;

/**
 * The legal form of a company in a text run, or null. A form after a number is a unit or a floor ("5 KG", "2. OG"),
 * not a form of company: the word before it has to hold a letter.
 */
export function legalFormIn(run: string): RegExpExecArray | null {
  const form = LEGAL_FORM.exec(run);
  if (form === null) return null;
  return /\S*\p{L}\S*$/u.test(run.slice(0, form.index).trimEnd()) ? form : null;
}
