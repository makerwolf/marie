/**
 * What the Austrian law says about input tax on the costs of a vehicle, by the kind of vehicle (ADR-0038, section 8). Used by the import to propose a tax
 * code for a combination of the account mapping once the person has said which vehicles the business had; nothing here books anything.
 *
 *  - `passenger_car` (Personenkraftwagen, Kombinationskraftwagen) and `motorcycle` (Kraftrad) with CO2 emissions: no deduction (§ 12 Abs 2 Z 2 lit b UStG:
 *    such expenses are not treated as made for the business; the exceptions of lit b, for example a driving school car, are not asked).
 *  - `zero_emission`: a Personenkraftwagen, Kombinationskraftwagen or Kraftrad with 0 g CO2/km: deduction under the general rules (§ 12 Abs 2 Z 2a UStG). The cost
 *    limits follow the acquisition cost, gross (UStR Rz 1985, idF 10.12.2025; the law names no Euro amounts, they follow from Z 2 lit a and BGBl II 466/2004; Q-31):
 *    up to 40 000 Euro full deduction; above that up to 80 000 the deduction stays and the part above 40 000 is taxed as self-supply (Eigenverbrauch, UStR Rz 59),
 *    which MARIE names and does not book; above 80 000 no deduction (Z 2 lit a). Without a stated cost the vehicle counts as deductible and `uncertain` says the
 *    limits could not be checked. Whether the limits apply the same way to leasing and rental is not settled.
 *  - `light_truck` (Kleinlastkraftwagen, Kleinbus): neither a Personenkraftwagen nor a Kombinationskraftwagen (§ 1 of the Verordnung BGBl II 2002/193), so lit b
 *    does not apply and the general rules decide. Whether a vehicle qualifies depends on its construction (§§ 2 to 5 of the Verordnung; the BMF keeps a list): the
 *    person says it does by choosing this kind.
 *
 * Read at RIS on 2026-12-07: § 12 UStG (lit b names "Personenkraftwagen, Kombinationskraftwagen oder Krafträdern", Z 2a "mit einem CO2-Emissionswert von 0 Gramm pro
 * Kilometer") and the text of BGBl II 2002/193 as published (§ 1, §§ 2 and 3). The amendments of that Verordnung were not read. Not reviewed by a tax advisor.
 */
import type { SourceRef } from '@marie/country-api';

export type VehicleKind = 'passenger_car' | 'zero_emission' | 'light_truck' | 'motorcycle';

export interface VehicleTreatment {
  readonly kind: VehicleKind;
  /** Input tax on the costs of such a vehicle may be deducted (under the general rules of § 12 UStG). */
  readonly inputTaxDeductible: boolean;
  /** The template key of the expense category the costs go to. */
  readonly categoryKey: string;
  readonly source: SourceRef;
  /** Something the law text leaves to the facts of the vehicle, or that was not read at the source. */
  readonly uncertain: string | null;
  /** Where the acquisition cost lies against the limits (`zero_emission` only; null for the other kinds). */
  readonly costBand: VehicleCostBand | null;
  /** In the band `self_supply`: the part of the cost above the first limit, in cents (self-supply tax is due on it; MARIE does not book it); else null. */
  readonly selfSupplyExcess: number | null;
}

/** `not_stated`: no cost given; `full`: up to the first limit; `self_supply`: above it, up to the second; `none`: above the second (no deduction). */
export type VehicleCostBand = 'not_stated' | 'full' | 'self_supply' | 'none';

const CHECKED_ON = '2026-12-07';
const USTG_12 = 'https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004873&Paragraf=12';
const VO_2002_193 = 'https://www.ris.bka.gv.at/Dokumente/BgblPdf/2002_193_2/2002_193_2.pdf';
/** Acquisition cost, gross, in cents: up to this full deduction, above it self-supply tax on the excess (UStR Rz 1985). */
export const VEHICLE_FULL_DEDUCTION_LIMIT = 4_000_000;
/** Acquisition cost, gross, in cents: above this no input tax deduction at all (UStR Rz 1985; § 12 Abs 2 Z 2 lit a UStG). */
export const VEHICLE_DEDUCTION_LIMIT = 8_000_000;
export const VEHICLE_LIMITS_SOURCE: SourceRef = { citation: 'UStR 2000 Rz 1985 (idF 10.12.2025); § 12 Abs 2 Z 2 lit a und Z 2a UStG; BGBl II 466/2004', url: 'https://findok.bmf.gv.at', checkedOn: '2026-12-17', reviewedByTaxAdvisor: false };

const ref = (citation: string, url: string): SourceRef => ({ citation, url, checkedOn: CHECKED_ON, reviewedByTaxAdvisor: false });

export const VEHICLE_CATEGORY_NOT_DEDUCTIBLE = 'AT:ea.vehicle_costs';
export const VEHICLE_CATEGORY_ZERO_EMISSION = 'AT:ea.vehicle_costs_zero_emission';

/** The categories whose combinations the vehicles decide. */
export const VEHICLE_CATEGORY_KEYS: readonly string[] = [VEHICLE_CATEGORY_NOT_DEDUCTIBLE, VEHICLE_CATEGORY_ZERO_EMISSION];

const TREATMENTS: Readonly<Record<VehicleKind, VehicleTreatment>> = {
  passenger_car: {
    kind: 'passenger_car',
    inputTaxDeductible: false,
    categoryKey: VEHICLE_CATEGORY_NOT_DEDUCTIBLE,
    source: ref('§ 12 Abs 2 Z 2 lit b UStG', USTG_12),
    uncertain: 'The exceptions of lit b (driving school, demonstration or resale vehicles, 80 % hire) are not asked.',
    costBand: null,
    selfSupplyExcess: null,
  },
  motorcycle: {
    kind: 'motorcycle',
    inputTaxDeductible: false,
    categoryKey: VEHICLE_CATEGORY_NOT_DEDUCTIBLE,
    source: ref('§ 12 Abs 2 Z 2 lit b UStG (Krafträder)', USTG_12),
    uncertain: 'The exceptions of lit b are not asked; a motorcycle with 0 g CO2/km is a zero-emission vehicle.',
    costBand: null,
    selfSupplyExcess: null,
  },
  zero_emission: {
    kind: 'zero_emission',
    inputTaxDeductible: true,
    categoryKey: VEHICLE_CATEGORY_ZERO_EMISSION,
    source: ref('§ 12 Abs 2 Z 2a UStG', USTG_12),
    uncertain: 'The acquisition cost is not stated, so the cost limits (UStR Rz 1985, Q-31) could not be checked.',
    costBand: 'not_stated',
    selfSupplyExcess: null,
  },
  light_truck: {
    kind: 'light_truck',
    inputTaxDeductible: true,
    categoryKey: VEHICLE_CATEGORY_NOT_DEDUCTIBLE,
    source: ref('§ 1 Verordnung BGBl II 2002/193 (Kleinlastkraftwagen and Kleinbusse are no Personenkraftwagen)', VO_2002_193),
    uncertain:
      'Whether the vehicle qualifies depends on its construction (§§ 2 to 5 of the Verordnung); amendments of the Verordnung were not read. The category of the zero-emission costs names 0 g CO2/km, so the costs go to the category with the non-deductible default and the tax code is the deductible one.',
    costBand: null,
    selfSupplyExcess: null,
  },
};

/**
 * The treatment of a vehicle by its kind and its acquisition cost, gross, in cents (null: not stated). The cost matters for `zero_emission` only (limits at
 * `VEHICLE_FULL_DEDUCTION_LIMIT` and `VEHICLE_DEDUCTION_LIMIT`, both inclusive in the lower band).
 */
export function vehicleTreatment(kind: VehicleKind, acquisitionCostGross: number | null = null): VehicleTreatment {
  const base = TREATMENTS[kind];
  if (kind !== 'zero_emission' || acquisitionCostGross === null) return base;
  if (acquisitionCostGross <= VEHICLE_FULL_DEDUCTION_LIMIT) return { ...base, uncertain: null, costBand: 'full', source: VEHICLE_LIMITS_SOURCE };
  if (acquisitionCostGross <= VEHICLE_DEDUCTION_LIMIT) {
    return {
      ...base,
      uncertain: 'Self-supply tax is due on the part of the cost above 40 000 Euro (UStR Rz 59); MARIE does not book it. Whether the limits apply the same way to leasing and rental is not settled.',
      costBand: 'self_supply',
      selfSupplyExcess: acquisitionCostGross - VEHICLE_FULL_DEDUCTION_LIMIT,
      source: VEHICLE_LIMITS_SOURCE,
    };
  }
  return { ...base, inputTaxDeductible: false, categoryKey: VEHICLE_CATEGORY_NOT_DEDUCTIBLE, uncertain: 'Above 80 000 Euro acquisition cost no input tax is deducted (§ 12 Abs 2 Z 2 lit a UStG).', costBand: 'none', source: VEHICLE_LIMITS_SOURCE };
}

/** The band of a vehicle for `vehicle.list` (null: the cost does not matter for its kind). */
export const vehicleCostBand = (kind: VehicleKind, acquisitionCostGross: number | null): VehicleCostBand | null => vehicleTreatment(kind, acquisitionCostGross).costBand;

/** What the import port `OpenYearCountry.vehicles` needs from the country. */
export const vehicleKnowledge = { categoryKeys: VEHICLE_CATEGORY_KEYS, treatment: vehicleTreatment, costBand: vehicleCostBand };
