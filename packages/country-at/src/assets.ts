/**
 * Asset register rules for Austria (ADR-0028). Nothing here was reviewed by a tax advisor.
 *
 * Sources: § 13 EStG (low-value assets: up to 1 000 Euro per asset, EStR Rz 737 and 740: net where the input tax is deductible,
 * gross otherwise), § 7 Abs 2 EStG (half-year rule), § 8 Abs 6 Z 1 EStG (passenger cars: at least eight years). Read at RIS on
 * 2026-12-01 by a fetch agent for the main session.
 */
import type { AssetClassRule, AssetRules, MinorUnits } from '@marie/country-api';
import { ESTG_URL, source } from './sources.js';

/** § 13 EStG: cost up to 1 000 Euro (BGBl. I 10/2022, from 2023). */
export const LOW_VALUE_LIMIT: MinorUnits = 100_000;

const lowValueSource = source('§ 13 EStG; EStR Rz 737, 740', ESTG_URL('13'));
const carSource = source('§ 8 Abs 6 Z 1 EStG', ESTG_URL('8'));

/**
 * The proposed useful lives have NO source: the EStR give ranges, not a table, and the former AfA tables are no law. They are
 * suggestions the person confirms. Only the minimum for cars is a statutory rule (§ 8 Abs 6 Z 1 EStG).
 */
const classes: readonly AssetClassRule[] = [
  { key: 'AT:asset.computer', labels: { 'de-AT': 'Computer und Zubehör', en: 'Computer and accessories' }, proposedLifeYears: 3 },
  { key: 'AT:asset.camera', labels: { 'de-AT': 'Kamera und Objektive', en: 'Camera and lenses' }, proposedLifeYears: 5 },
  { key: 'AT:asset.furniture', labels: { 'de-AT': 'Büromöbel und Einrichtung', en: 'Furniture and fittings' }, proposedLifeYears: 10 },
  { key: 'AT:asset.passenger_car', labels: { 'de-AT': 'Pkw und Kombi', en: 'Passenger car' }, proposedLifeYears: 8, minLifeYears: 8, source: carSource },
  { key: 'AT:asset.other', labels: { 'de-AT': 'Sonstiges Wirtschaftsgut', en: 'Other asset' }, proposedLifeYears: 5 },
];

/**
 * Expense categories on which a receipt buys no asset: wages, rent, insurance, travel and the like. MARIE's own judgement, no
 * source; only a help for the screens (the booking refuses nothing because of it). Not reviewed by a tax advisor.
 */
const neverAssetCategoryKeys: readonly string[] = [
  'wages',
  'depreciation',
  'asset_book_value_disposed',
  'travel',
  'rent_leasing',
  'interest',
  'own_social_insurance',
  'insurance',
  'training',
  'memberships',
  'postage',
  'utilities',
  'bank_fees',
  'tax_office_charges',
].map((key) => `AT:ea.${key}`);

export const assetRules: AssetRules = {
  lowValueLimit: LOW_VALUE_LIMIT,
  lowValueSource,
  lowValueCategoryKey: 'AT:ea.low_value_assets',
  neverAssetCategoryKeys,
  depreciationCategoryKey: 'AT:ea.depreciation',
  bookValueDisposedCategoryKey: 'AT:ea.asset_book_value_disposed',
  saleProceedsCategoryKey: 'AT:ea.asset_sale_proceeds',
  classes,
  // § 7 Abs 2 EStG: used for more than six months of the year -> the full yearly amount, otherwise half.
  halfYear: { fullYearUpToMonth: 6, fullYearUpToDay: 30, source: source('§ 7 Abs 2 EStG', ESTG_URL('7')) },
  suggestCapitalise: (cost, deductible) => ({
    suggestion: cost > LOW_VALUE_LIMIT ? 'capitalise' : 'choice',
    limit: LOW_VALUE_LIMIT,
    basis: deductible ? 'net' : 'gross',
  }),
};
