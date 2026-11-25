/**
 * Country module for Austria: first slice.
 *
 * Every number here was read in the consolidated law text at RIS on the
 * `checkedOn` date (docs/REQUIREMENTS_AT.md, entries marked [V]). Nothing in
 * this module has been reviewed by a tax advisor yet; `reviewedByTaxAdvisor`
 * says so on every rule and must only be changed after that review.
 */
import {
  OutsideKnowledgeError,
  type ConformanceFixture,
  type CountryModule,
  type IsoDate,
  type MinorUnits,
  type RecordType,
  type SourceRef,
  type TaxCode,
  type ThresholdEvaluation,
  type ThresholdMonitor,
  type VatScheme,
} from '@marie/country-api';

const ris = (lawNumber: number, paragraph: string) =>
  `https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=${lawNumber}&Paragraf=${paragraph}`;

const USTG = 10004873;
const BAO = 10003940;

const source = (citation: string, url: string): SourceRef => ({
  citation,
  url,
  checkedOn: '2026-11-24',
  reviewedByTaxAdvisor: false,
});

/**
 * The module answers for 2026 only. The small-business rule changed on
 * 2025-01-01 and the 4.9 % rate started on 2026-07-01; earlier and later years
 * are added with their own verified data.
 */
const KNOWLEDGE_FROM: IsoDate = '2026-01-01';
const KNOWLEDGE_UNTIL: IsoDate = '2026-12-31';

const SMALL_BUSINESS_MONITOR = 'AT:small_business_turnover';

/** § 6 Abs 1 Z 27 UStG: "die Umsatzgrenze von 55 000 Euro (Kleinunternehmergrenze)". */
const SMALL_BUSINESS_THRESHOLD: MinorUnits = 55_000_00;
/** Same provision: exceeding "um nicht mehr als 10%" keeps the exemption until the end of the year. */
const SMALL_BUSINESS_TOLERANCE_LIMIT: MinorUnits = SMALL_BUSINESS_THRESHOLD + SMALL_BUSINESS_THRESHOLD / 10;

/** § 132 Abs 1 BAO: seven years, counted from the end of the calendar year. */
const RETENTION_YEARS = 7;

const smallBusinessSource = source('§ 6 Abs 1 Z 27 UStG', ris(USTG, '6'));
const ratesSource = (paragraph: string) => source(`§ 10 ${paragraph} UStG`, ris(USTG, '10'));
const retentionSource = source('§ 132 Abs 1 BAO', ris(BAO, '132'));

const schemes: readonly VatScheme[] = [
  {
    key: 'AT:standard',
    chargesVat: true,
    mayDeductInputVat: true,
    source: source('§ 10, § 12 UStG', ris(USTG, '10')),
  },
  {
    key: 'AT:small_business',
    chargesVat: false,
    mayDeductInputVat: false,
    source: smallBusinessSource,
  },
];

const taxCodes: readonly TaxCode[] = [
  {
    key: 'AT:vat.standard',
    direction: 'both',
    category: 'taxable',
    rate: 2000,
    validFrom: KNOWLEDGE_FROM,
    source: ratesSource('Abs 1'),
  },
  {
    key: 'AT:vat.reduced_13',
    direction: 'both',
    category: 'taxable',
    rate: 1300,
    validFrom: KNOWLEDGE_FROM,
    source: ratesSource('Abs 3'),
  },
  {
    key: 'AT:vat.reduced_10',
    direction: 'both',
    category: 'taxable',
    rate: 1000,
    validFrom: KNOWLEDGE_FROM,
    source: ratesSource('Abs 2'),
  },
  {
    key: 'AT:vat.reduced_4_9',
    direction: 'both',
    category: 'taxable',
    rate: 490,
    validFrom: '2026-07-01',
    source: ratesSource('Abs 1a'),
  },
  {
    key: 'AT:vat.special_19',
    direction: 'both',
    category: 'taxable',
    rate: 1900,
    validFrom: KNOWLEDGE_FROM,
    source: ratesSource('Abs 4'),
  },
  {
    key: 'AT:vat.exempt.small_business',
    direction: 'output',
    category: 'small_business',
    rate: 0,
    validFrom: KNOWLEDGE_FROM,
    source: smallBusinessSource,
  },
];

const monitors: readonly ThresholdMonitor[] = [
  {
    key: SMALL_BUSINESS_MONITOR,
    // UStR 2000 Rz 995 (version of 2025-12-10): the time of supply decides, not the payment.
    measure: 'turnover_by_supply_date',
    window: 'calendar_year',
    source: smallBusinessSource,
  },
];

function assertKnown(on: IsoDate): void {
  if (on < KNOWLEDGE_FROM || on > KNOWLEDGE_UNTIL) {
    throw new OutsideKnowledgeError('AT', on, KNOWLEDGE_FROM, KNOWLEDGE_UNTIL);
  }
}

function evaluateSmallBusiness(amount: MinorUnits): ThresholdEvaluation {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new RangeError(`Turnover must be a non-negative integer in minor units, got ${amount}.`);
  }
  if (amount <= SMALL_BUSINESS_THRESHOLD) {
    return { status: 'within', messageKey: 'AT:small_business.within' };
  }
  if (amount <= SMALL_BUSINESS_TOLERANCE_LIMIT) {
    return { status: 'tolerance', messageKey: 'AT:small_business.tolerance' };
  }
  return { status: 'exceeded', messageKey: 'AT:small_business.exceeded' };
}

function retainUntil(_recordType: RecordType, relatesTo: IsoDate): IsoDate {
  const year = Number(relatesTo.slice(0, 4));
  if (!Number.isInteger(year)) throw new RangeError(`Not an ISO date: ${relatesTo}`);
  return `${year + RETENTION_YEARS}-12-31`;
}

const fixtures: readonly ConformanceFixture[] = [
  {
    kind: 'tax_code_rate',
    name: 'standard rate is 20 %',
    on: '2026-03-15',
    taxCodeKey: 'AT:vat.standard',
    expectRate: 2000,
    source: ratesSource('Abs 1'),
  },
  {
    kind: 'tax_code_rate',
    name: '4.9 % rate does not exist before 2026-07-01',
    on: '2026-06-30',
    taxCodeKey: 'AT:vat.reduced_4_9',
    expectRate: null,
    source: ratesSource('Abs 1a'),
  },
  {
    kind: 'tax_code_rate',
    name: '4.9 % rate exists from 2026-07-01',
    on: '2026-07-01',
    taxCodeKey: 'AT:vat.reduced_4_9',
    expectRate: 490,
    source: ratesSource('Abs 1a'),
  },
  {
    kind: 'threshold',
    name: 'exactly 55 000 Euro is within the small-business threshold',
    monitorKey: SMALL_BUSINESS_MONITOR,
    amount: 55_000_00,
    on: '2026-10-01',
    expectStatus: 'within',
    source: smallBusinessSource,
  },
  {
    kind: 'threshold',
    name: '55 500 Euro is within the 10 % tolerance (UStR Rz 996, example 1)',
    monitorKey: SMALL_BUSINESS_MONITOR,
    amount: 55_500_00,
    on: '2026-12-31',
    expectStatus: 'tolerance',
    source: smallBusinessSource,
  },
  {
    kind: 'threshold',
    name: 'exactly 60 500 Euro is still within the tolerance',
    monitorKey: SMALL_BUSINESS_MONITOR,
    amount: 60_500_00,
    on: '2026-11-01',
    expectStatus: 'tolerance',
    source: smallBusinessSource,
  },
  {
    kind: 'threshold',
    name: '61 800 Euro exceeds the tolerance (UStR Rz 996, example 2)',
    monitorKey: SMALL_BUSINESS_MONITOR,
    amount: 61_800_00,
    on: '2026-11-01',
    expectStatus: 'exceeded',
    source: smallBusinessSource,
  },
  {
    kind: 'retention',
    name: 'a receipt of March 2026 is kept until the end of 2033',
    recordType: 'receipt',
    relatesTo: '2026-03-15',
    expectRetainUntil: '2033-12-31',
    source: retentionSource,
  },
];

export const austria: CountryModule = {
  meta: {
    code: 'AT',
    name: 'Österreich',
    defaultCurrency: 'EUR',
    locales: ['de-AT', 'en'],
    moduleVersion: '0.0.0',
    knowledgeFrom: KNOWLEDGE_FROM,
    knowledgeUntil: KNOWLEDGE_UNTIL,
  },

  taxProfile: {
    schemes: () => schemes,
  },

  tax: {
    codes(on) {
      assertKnown(on);
      return taxCodes.filter((code) => code.validFrom <= on && (code.validUntil === undefined || on <= code.validUntil));
    },
  },

  thresholds: {
    monitors: (schemeKey) => (schemeKey === 'AT:small_business' ? monitors : []),
    evaluate(monitorKey, amount, on) {
      assertKnown(on);
      if (monitorKey !== SMALL_BUSINESS_MONITOR) {
        throw new RangeError(`Unknown threshold monitor: ${monitorKey}`);
      }
      return evaluateSmallBusiness(amount);
    },
  },

  retention: {
    retainUntil,
  },

  conformance: {
    fixtures: () => fixtures,
  },
};
export * from "./uva/index.js";
