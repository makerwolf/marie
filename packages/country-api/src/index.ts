/**
 * The interface every MARIE country module implements.
 *
 * The core imports this package and nothing country-specific. A country module
 * imports this package and nothing from the core. See docs/ARCHITECTURE.md,
 * section 4, and docs/adr/0008-country-modules.md.
 *
 * This is the first slice of the interface: metadata, tax profile schemes, tax
 * codes, thresholds and retention. Invoice rules, chart templates, forms and
 * e-invoice formats are added as the features that need them are built.
 */

/** A calendar date as `YYYY-MM-DD`. Business dates never carry a time. */
export type IsoDate = string;

/** An amount in the smallest unit of its currency (cents). Always an integer. */
export type MinorUnits = number;

/** A percentage as integer basis points: 20 % is 2000, 4.9 % is 490. */
export type BasisPoints = number;

/** Where a rule or number comes from, and whether a tax advisor has confirmed it. */
export interface SourceRef {
  /** Legal citation, e.g. `§ 6 Abs 1 Z 27 UStG`. */
  readonly citation: string;
  readonly url: string;
  /** The day the source was last read. */
  readonly checkedOn: IsoDate;
  readonly reviewedByTaxAdvisor: boolean;
}

export interface CountryMeta {
  /** ISO 3166-1 alpha-2 code. */
  readonly code: string;
  readonly name: string;
  readonly defaultCurrency: string;
  readonly locales: readonly string[];
  readonly moduleVersion: string;
  /**
   * The module's rules are valid for business dates in this range (inclusive).
   * Outside it the module refuses to answer rather than guess.
   */
  readonly knowledgeFrom: IsoDate;
  readonly knowledgeUntil: IsoDate;
}

export interface VatScheme {
  /** Stable key, e.g. `AT:small_business`. */
  readonly key: string;
  readonly chargesVat: boolean;
  readonly mayDeductInputVat: boolean;
  readonly source: SourceRef;
}

export type TaxDirection = 'output' | 'input' | 'both';

export type TaxCategory =
  | 'taxable'
  | 'exempt'
  | 'outside_scope'
  | 'reverse_charge'
  | 'intra_community'
  | 'small_business';

export interface TaxCode {
  /** Stable key, e.g. `AT:vat.standard`. Stored on lines together with a rate snapshot. */
  readonly key: string;
  readonly direction: TaxDirection;
  readonly category: TaxCategory;
  readonly rate: BasisPoints;
  readonly validFrom: IsoDate;
  /** Inclusive. Absent means open-ended within the module's knowledge range. */
  readonly validUntil?: IsoDate;
  readonly source: SourceRef;
}

export interface ThresholdMonitor {
  /** Stable key, e.g. `AT:small_business_turnover`. */
  readonly key: string;
  /** What is measured, and on which date basis. */
  readonly measure: 'turnover_by_supply_date';
  readonly window: 'calendar_year';
  readonly source: SourceRef;
}

export type ThresholdStatus = 'within' | 'tolerance' | 'exceeded';

export interface ThresholdEvaluation {
  readonly status: ThresholdStatus;
  /** Key of the message explaining the consequence; the text lives in the module's messages. */
  readonly messageKey: string;
}

export type RecordType = 'journal' | 'receipt' | 'issued_invoice' | 'bank_statement';

export interface CountryModule {
  readonly meta: CountryMeta;

  readonly taxProfile: {
    schemes(): readonly VatScheme[];
  };

  readonly tax: {
    /** Tax codes valid on the given date. Throws `OutsideKnowledgeError` outside the knowledge range. */
    codes(on: IsoDate): readonly TaxCode[];
  };

  readonly thresholds: {
    monitors(schemeKey: string): readonly ThresholdMonitor[];
    /** `amount` is the measured figure for the monitor's window that contains `on`. */
    evaluate(monitorKey: string, amount: MinorUnits, on: IsoDate): ThresholdEvaluation;
  };

  readonly retention: {
    /** The last day on which the record must still be kept. */
    retainUntil(recordType: RecordType, relatesTo: IsoDate): IsoDate;
  };

  readonly conformance: {
    fixtures(): readonly ConformanceFixture[];
  };
}

/** Thrown when a module is asked about a date its rules do not cover. */
export class OutsideKnowledgeError extends Error {
  constructor(
    readonly countryCode: string,
    readonly on: IsoDate,
    readonly knowledgeFrom: IsoDate,
    readonly knowledgeUntil: IsoDate,
  ) {
    super(
      `Country module ${countryCode} has no verified rules for ${on} (known range: ${knowledgeFrom} to ${knowledgeUntil}).`,
    );
    this.name = 'OutsideKnowledgeError';
  }
}

/**
 * A scenario with an expected answer that a module ships about itself. The
 * conformance suite runs every fixture of every module the same way.
 */
export type ConformanceFixture =
  | {
      readonly kind: 'tax_code_rate';
      readonly name: string;
      readonly on: IsoDate;
      readonly taxCodeKey: string;
      /** `null` means the code must not be offered on that date. */
      readonly expectRate: BasisPoints | null;
      readonly source: SourceRef;
    }
  | {
      readonly kind: 'threshold';
      readonly name: string;
      readonly monitorKey: string;
      readonly amount: MinorUnits;
      readonly on: IsoDate;
      readonly expectStatus: ThresholdStatus;
      readonly source: SourceRef;
    }
  | {
      readonly kind: 'retention';
      readonly name: string;
      readonly recordType: RecordType;
      readonly relatesTo: IsoDate;
      readonly expectRetainUntil: IsoDate;
      readonly source: SourceRef;
    };

export interface ConformanceFailure {
  readonly fixture: string;
  readonly message: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(value: string): value is IsoDate {
  if (!ISO_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * Checks a module against the structural rules of the interface and runs its
 * own fixtures. Returns the failures; an empty list means the module conforms.
 */
export function runConformance(module: CountryModule): ConformanceFailure[] {
  const failures: ConformanceFailure[] = [];
  const fail = (fixture: string, message: string) => failures.push({ fixture, message });
  const { meta } = module;

  if (!/^[A-Z]{2}$/.test(meta.code)) fail('meta', `code "${meta.code}" is not an ISO 3166-1 alpha-2 code`);
  if (!isIsoDate(meta.knowledgeFrom) || !isIsoDate(meta.knowledgeUntil)) {
    fail('meta', 'knowledgeFrom and knowledgeUntil must be ISO dates');
  } else if (meta.knowledgeFrom > meta.knowledgeUntil) {
    fail('meta', 'knowledgeFrom is after knowledgeUntil');
  }

  const prefix = `${meta.code}:`;
  for (const scheme of module.taxProfile.schemes()) {
    if (!scheme.key.startsWith(prefix)) fail('taxProfile', `scheme key "${scheme.key}" lacks the "${prefix}" prefix`);
  }

  for (const on of [meta.knowledgeFrom, meta.knowledgeUntil]) {
    if (!isIsoDate(on)) continue;
    const seen = new Set<string>();
    for (const code of module.tax.codes(on)) {
      if (!code.key.startsWith(prefix)) fail('tax', `tax code key "${code.key}" lacks the "${prefix}" prefix`);
      if (seen.has(code.key)) fail('tax', `tax code "${code.key}" is offered twice on ${on}`);
      seen.add(code.key);
      if (!Number.isInteger(code.rate) || code.rate < 0) fail('tax', `tax code "${code.key}" has a non-integer or negative rate`);
      if (!code.source.citation || !code.source.url) fail('tax', `tax code "${code.key}" has no source`);
    }
  }

  const fixtures = module.conformance.fixtures();
  if (fixtures.length === 0) fail('conformance', 'the module ships no fixtures');

  for (const fixture of fixtures) {
    try {
      switch (fixture.kind) {
        case 'tax_code_rate': {
          const code = module.tax.codes(fixture.on).find((c) => c.key === fixture.taxCodeKey);
          const actual = code?.rate ?? null;
          if (actual !== fixture.expectRate) {
            fail(fixture.name, `expected rate ${fixture.expectRate}, got ${actual}`);
          }
          break;
        }
        case 'threshold': {
          const actual = module.thresholds.evaluate(fixture.monitorKey, fixture.amount, fixture.on).status;
          if (actual !== fixture.expectStatus) {
            fail(fixture.name, `expected status ${fixture.expectStatus}, got ${actual}`);
          }
          break;
        }
        case 'retention': {
          const actual = module.retention.retainUntil(fixture.recordType, fixture.relatesTo);
          if (actual !== fixture.expectRetainUntil) {
            fail(fixture.name, `expected ${fixture.expectRetainUntil}, got ${actual}`);
          }
          break;
        }
      }
    } catch (error) {
      fail(fixture.name, `threw ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return failures;
}
