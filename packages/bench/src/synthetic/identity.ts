/**
 * Invented identities. Everything is visibly fake; where a format matters the
 * format is valid: VAT ID check digit for the first country (ATU...), IBAN
 * check digits for every country. Other VAT ID formats are shape-only.
 */
import { Rng } from './prng.js';

export interface Party {
  readonly name: string;
  readonly street: string;
  /** Postal code and town, as printed on one line. */
  readonly town: string;
  readonly country: string;
  readonly vatId: string | null;
  readonly email: string;
}

/** Digits of `value` as a number string, mod 97 of a long digit string. */
function mod97(digits: string): number {
  let remainder = 0;
  for (const d of digits) remainder = (remainder * 10 + Number(d)) % 97;
  return remainder;
}

/** IBAN from country code and BBAN; check digits are computed (ISO 13616). */
export function makeIban(country: string, bban: string): string {
  const numeric = (bban + country + '00').replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  const check = String(98 - mod97(numeric)).padStart(2, '0');
  return `${country}${check}${bban}`;
}

export function ibanIsValid(iban: string): boolean {
  const compact = iban.replace(/\s/g, '');
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(compact)) return false;
  const numeric = (compact.slice(4) + compact.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  return mod97(numeric) === 1;
}

/** Check digit of the 8-digit "U" + digits VAT number format: weights 1,2,1,2,1,2,1 with digit sums, then 10 - (sum + 4) mod 10. */
export function vatCheckDigitU(first7: string): number {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const digit = Number(first7[i]);
    const weighted = i % 2 === 1 ? digit * 2 : digit;
    sum += Math.floor(weighted / 10) + (weighted % 10);
  }
  return (10 - ((sum + 4) % 10)) % 10;
}

export function vatIdUFormat(prefix: string, rng: Rng): string {
  const first7 = rng.digits(7);
  return `${prefix}U${first7}${vatCheckDigitU(first7)}`;
}

export function vatIdIsValidU(vatId: string): boolean {
  const match = /^[A-Z]{2}U(\d{7})(\d)$/.exec(vatId);
  return match !== null && vatCheckDigitU(match[1] as string) === Number(match[2]);
}

const SILLY_A = ['Zwirbel', 'Brummel', 'Kasper', 'Nimmer', 'Quatsch', 'Schnapp', 'Tüftel', 'Fiktiv', 'Probe', 'Dummy'];
const SILLY_B = ['werk', 'handel', 'bedarf', 'technik', 'service', 'logistik', 'druck', 'büro'];
const STREETS = ['Probegasse', 'Beispielweg', 'Fantasieallee', 'Testgasse', 'Kuckucksweg', 'Dummystraße', 'Phantasiering'];
const TOWNS_AT = ['Musterhausen', 'Fiktivburg', 'Probenau', 'Nimmerdorf'];
const TOWNS_DE = ['Fiktivstadt', 'Probenheim', 'Musterbach', 'Nimmerlingen'];
const CLOUD_A = ['Nimbus', 'Wobble', 'Zorbit', 'Quibble', 'Blorp', 'Fluffo'];
const CLOUD_B = ['Cloud', 'Soft', 'Labs', 'Metrics', 'Stack'];
const CUSTOMERS = ['Beispiel Kunde e.U.', 'Muster Beratung OG', 'Probe & Partner GmbH', 'Fantasie Werkstatt e.U.', 'Testkunde Handels GmbH'];

export type Region = 'AT' | 'DE' | 'IE' | 'US';

export function makeSupplier(rng: Rng, region: Region): Party {
  const number = rng.int(1, 99);
  switch (region) {
    case 'AT': {
      const name = `${rng.pick(SILLY_A)}${rng.pick(SILLY_B)} ${rng.pick(['GmbH', 'KG', 'e.U.', 'OG'])}`;
      return {
        name,
        street: `${rng.pick(STREETS)} ${number}`,
        town: `${rng.int(1000, 9899)} ${rng.pick(TOWNS_AT)}`,
        country: 'AT',
        vatId: vatIdUFormat('AT', rng),
        email: `office@${slug(name)}.example.com`,
      };
    }
    case 'DE': {
      const name = `${rng.pick(SILLY_A)} & ${rng.pick(SILLY_A)} ${rng.pick(['Bürobedarf', 'Handels', 'Technik'])} GmbH`;
      return {
        name,
        street: `${rng.pick(STREETS)} ${number}`,
        town: `${rng.int(10000, 99999)} ${rng.pick(TOWNS_DE)}`,
        country: 'DE',
        vatId: `DE${rng.digits(9)}`,
        email: `rechnung@${slug(name)}.example.com`,
      };
    }
    case 'IE': {
      const name = `${rng.pick(CLOUD_A)}${rng.pick(CLOUD_B)} Ltd`;
      return {
        name,
        street: `${number} Quibble Lane`,
        town: `Testown D${rng.digits(2)} XX${rng.digits(2)}`,
        country: 'IE',
        vatId: `IE${rng.digits(7)}${rng.pick(['A', 'B', 'H', 'W'])}`,
        email: `billing@${slug(name)}.example.com`,
      };
    }
    case 'US': {
      const name = `${rng.pick(CLOUD_A)}${rng.pick(CLOUD_B)} Inc.`;
      return {
        name,
        street: `${number}00 Example Way`,
        town: `Faketown, CA 90${rng.digits(3)}`,
        country: 'US',
        vatId: null,
        email: `billing@${slug(name)}.example.com`,
      };
    }
  }
}

export function makeCustomer(rng: Rng, withVatId: boolean): Party {
  return {
    name: rng.pick(CUSTOMERS),
    street: `${rng.pick(STREETS)} ${rng.int(1, 60)}`,
    town: `${rng.int(1000, 9899)} ${rng.pick(TOWNS_AT)}`,
    country: 'AT',
    vatId: withVatId ? vatIdUFormat('AT', rng) : null,
    email: 'kunde@example.com',
  };
}

function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/ü/g, 'ue')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export function makeIbanFor(country: string, rng: Rng): string {
  if (country === 'AT') return makeIban('AT', rng.digits(5) + rng.digits(11));
  if (country === 'DE') return makeIban('DE', rng.digits(8) + rng.digits(10));
  if (country === 'IE') return makeIban('IE', 'TEST' + rng.digits(14));
  throw new Error(`no IBAN format for ${country}`);
}

export function formatAddress(party: Pick<Party, 'street' | 'town'>): string {
  return `${party.street}, ${party.town}`;
}
