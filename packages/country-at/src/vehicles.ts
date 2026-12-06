/**
 * What the Austrian law says about input tax on the costs of a vehicle, by the kind of vehicle (ADR-0038, section 8). Used by the import to propose a tax
 * code for a combination of the account mapping once the person has said which vehicles the business had; nothing here books anything.
 *
 *  - `passenger_car` (Personenkraftwagen, Kombinationskraftwagen) and `motorcycle` (Kraftrad) with CO2 emissions: no deduction (§ 12 Abs 2 Z 2 lit b UStG:
 *    such expenses are not treated as made for the business; the exceptions of lit b, for example a driving school car, are not asked).
 *  - `zero_emission`: a Personenkraftwagen, Kombinationskraftwagen or Kraftrad with 0 g CO2/km: deduction under the general rules (§ 12 Abs 2 Z 2a UStG). The cost
 *    limits (UStR Rz 1985: full deduction up to 40 000 Euro, none above 80 000, Q-31) are not known to MARIE.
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
}

const CHECKED_ON = '2026-12-07';
const USTG_12 = 'https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004873&Paragraf=12';
const VO_2002_193 = 'https://www.ris.bka.gv.at/Dokumente/BgblPdf/2002_193_2/2002_193_2.pdf';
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
  },
  motorcycle: {
    kind: 'motorcycle',
    inputTaxDeductible: false,
    categoryKey: VEHICLE_CATEGORY_NOT_DEDUCTIBLE,
    source: ref('§ 12 Abs 2 Z 2 lit b UStG (Krafträder)', USTG_12),
    uncertain: 'The exceptions of lit b are not asked; a motorcycle with 0 g CO2/km is a zero-emission vehicle.',
  },
  zero_emission: {
    kind: 'zero_emission',
    inputTaxDeductible: true,
    categoryKey: VEHICLE_CATEGORY_ZERO_EMISSION,
    source: ref('§ 12 Abs 2 Z 2a UStG', USTG_12),
    uncertain: 'The cost limits of the acquisition (UStR Rz 1985, Q-31) are not known to MARIE; Z 2 lit a stays untouched.',
  },
  light_truck: {
    kind: 'light_truck',
    inputTaxDeductible: true,
    categoryKey: VEHICLE_CATEGORY_NOT_DEDUCTIBLE,
    source: ref('§ 1 Verordnung BGBl II 2002/193 (Kleinlastkraftwagen and Kleinbusse are no Personenkraftwagen)', VO_2002_193),
    uncertain:
      'Whether the vehicle qualifies depends on its construction (§§ 2 to 5 of the Verordnung); amendments of the Verordnung were not read. The category of the zero-emission costs names 0 g CO2/km, so the costs go to the category with the non-deductible default and the tax code is the deductible one.',
  },
};

export const vehicleTreatment = (kind: VehicleKind): VehicleTreatment => TREATMENTS[kind];

/** What the import port `OpenYearCountry.vehicles` needs from the country. */
export const vehicleKnowledge = { categoryKeys: VEHICLE_CATEGORY_KEYS, treatment: vehicleTreatment };
