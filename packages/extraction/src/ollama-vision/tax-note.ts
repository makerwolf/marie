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

/** Negations that stand within a few letters before the phrase. */
const NEGATIONS_NEAR: readonly string[] = ['keine', 'kein', 'nicht', 'ohne', 'without', 'pasde', 'zonder', 'geen'];
/** Short negations that count only when they end the words before the phrase (anywhere else they are part of other words). */
const NEGATIONS_END: readonly string[] = ['no', 'not', 'non', 'sin'];
/** What may stand between a short negation and the phrase ("not an intra-Community supply", "non è una cessione"). */
const FILLERS: readonly string[] = ['', 'a', 'an', 'the', 'is', 'isa', 'isan', 'isthe', 'euna', 'eun', 'una', 'un'];
const NEAR = 16;

function negated(text: string, at: number): boolean {
  const before = text.slice(Math.max(0, at - NEAR), at);
  return NEGATIONS_NEAR.some((word) => before.includes(word)) || NEGATIONS_END.some((word) => FILLERS.some((filler) => before.endsWith(word + filler)));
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
