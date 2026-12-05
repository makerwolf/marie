/**
 * The last day the Austrian module answers for. One constant for the whole module: `index.ts` (rates, forms, chart,
 * thresholds), `invoicing.ts` (invoice rules) and `uva/u30.ts` (the last period of the periodic VAT return) read it.
 * Extend it only together with the dated values, the form versions and their tests; `knowledge.test.ts` warns from
 * 1 October of this year on.
 */
import type { IsoDate } from '@marie/country-api';

export const KNOWLEDGE_UNTIL: IsoDate = '2027-12-31';
