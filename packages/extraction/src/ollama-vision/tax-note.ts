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

function negated(text: string, at: number): boolean {
  const before = text.slice(Math.max(0, at - 40), at);
  return NEGATIONS.some((word) => FILLERS.some((filler) => before.endsWith(word + filler)));
}

/**
 * Says `intra_community_supply` when the text names an exempt intra-Community supply of goods. Null when it does not, when the phrase stands
 * only after a negation ("keine innergemeinschaftliche Lieferung"), or when the text also holds a reverse-charge or triangular-transaction note
 * (then the case is not clear). `compact` is the compact text of the evidence; the accents are folded here.
 */
export function taxNoteOf(compact: string): TaxNote | null {
  const text = fold(compact);
  let positive = false;
  for (const phrase of SUPPLY_PHRASES) {
    for (let at = text.indexOf(phrase); at >= 0 && !positive; at = text.indexOf(phrase, at + 1)) positive = !negated(text, at);
  }
  if (!positive || AMBIGUOUS_PHRASES.some((phrase) => text.includes(phrase))) return null;
  return 'intra_community_supply';
}
