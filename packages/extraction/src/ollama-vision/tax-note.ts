/**
 * A tax note printed on the document that says what kind of supply it is (ADR-0057 "A tax note on the document"). A pure function over the
 * text of a PDF; the model is never asked. Only the exempt intra-Community supply of GOODS is known today.
 */

/** What a note on a document says. */
export type TaxNote = 'intra_community_supply';

/** Lower case, accents folded (ß to ss, diacritics dropped), letters and digits only: the compact text of the evidence, folded once more. */
function fold(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/ß/gu, 'ss')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();
}

/** The supply of GOODS in six languages. A service ("Leistung", "service", "prestation") and an acquisition ("Erwerb") are other things. Compact and folded. */
const SUPPLY_PHRASES: readonly string[] = [
  'innergemeinschaftlichelieferung', // de
  'innergemeinschaftlichenlieferung', // de, declined: "einer innergemeinschaftlichen Lieferung"
  'intracommunitysupply', // en
  'intracommunitydelivery',
  'intracommunitarysupply',
  'intraeusupply',
  'intraeudelivery',
  'livraisonintracommunautaire', // fr
  'livraisonsintracommunautaires',
  'cessioneintracomunitaria', // it
  'cessioniintracomunitarie',
  'cessioneintracomunitarie',
  'entregaintracomunitaria', // es
  'entregasintracomunitarias',
  'intracommunautairelevering', // nl
];

/** The buyer owes the tax, or a triangular transaction: then the note alone does not decide. Compact and folded. */
const AMBIGUOUS_PHRASES: readonly string[] = [
  'steuerschuldnerschaft',
  'steuerschuldgeht',
  'ubergangdersteuerschuld',
  'uebergangdersteuerschuld',
  'schuldnerderumsatzsteuer',
  'reversecharge',
  'liablefortax',
  'liableforthetax',
  'autoliquidation',
  'inversionecontabile',
  'inversiondelsujetopasivo',
  'btwverlegd',
  'dreiecksgeschaft',
  'dreiecksgeschaeft',
  'triangular',
  'triangulaire',
  'triangolar',
  'driehoek',
];

/**
 * Negations count only when they negate the phrase itself: directly before it, or with one of the fillers between. "Keine USt, innergemeinschaftliche
 * Lieferung" and "ohne MwSt., innergemeinschaftliche Lieferung" deny the tax, not the supply, and are the usual wording of a genuine note.
 */
const NEGATIONS: readonly string[] = ['keine', 'keiner', 'nicht', 'ohne', 'without', 'pasde', 'pasune', 'zonder', 'geen', 'no', 'not', 'non', 'sin'];
/** What may stand between a negation and the phrase ("keine steuerfreie ...", "not an ...", "non e una ..."). */
const FILLERS: readonly string[] = [
  '', 'steuerfreie', 'steuerfreien', 'eine', 'einer', 'als', 'um', 'umeine', 'umeinesteuerfreie', 'a', 'an', 'the', 'is', 'isa', 'isan', 'isthe', 'anexempt', 'exempt', 'euna', 'eun', 'esuna', 'una', 'un',
];

/** A negation and its filler end the words before a phrase: whole words only ("Invoice No. Intra-Community supply" has no "no" in front). */
function negated(words: readonly string[]): boolean {
  for (let count = 1; count <= MAX_NEGATION_WORDS && count <= words.length; count++) {
    const before = words.slice(words.length - count).join('');
    if (NEGATIONS.some((word) => FILLERS.some((filler) => before === word + filler))) return true;
  }
  return false;
}
/** Words that a negation and its filler may span ("keine steuerfreie", "not an exempt", "non e una"). */
const MAX_NEGATION_WORDS = 4;

/**
 * Says `intra_community_supply` when the text names an exempt intra-Community supply of goods. Null when it does not, when the phrase stands
 * only after a negation ("keine innergemeinschaftliche Lieferung"), or when the text also holds a reverse-charge or triangular-transaction note
 * (then the case is not clear). `text` is the text with its spaces (negations are whole words); case and accents are folded here.
 */
export function taxNoteOf(text: string): TaxNote | null {
  // the words as printed (a hyphen or a dot inside a word is no break), each folded; the compact text is their concatenation
  const raw = text.split(/\s+/).filter((token) => fold(token) !== '');
  const words = raw.map(fold);
  // "No." and "No:" are the abbreviation of "number" ("Invoice No. Intra-Community supply"), not a denial
  const negatable = raw.map((token, i) => (/^no[.:]/i.test(token) ? '' : (words[i] as string)));
  const starts: number[] = [];
  let compact = '';
  for (const word of words) {
    starts.push(compact.length);
    compact += word;
  }
  const wordAt = (at: number): number => {
    let index = starts.length - 1;
    while (index > 0 && (starts[index] as number) > at) index--;
    return index;
  };
  const standsAffirmed = (phrase: string): boolean => {
    for (let at = compact.indexOf(phrase); at >= 0; at = compact.indexOf(phrase, at + 1)) {
      const index = wordAt(at);
      const partial = compact.slice(starts[index] as number, at);
      if (!negated([...negatable.slice(0, index), ...(partial === '' ? [] : [partial])])) return true;
    }
    return false;
  };
  const positive = SUPPLY_PHRASES.some(standsAffirmed);
  if (!positive || AMBIGUOUS_PHRASES.some((phrase) => compact.includes(phrase))) return null;
  return 'intra_community_supply';
}
