/**
 * The destinations MARIE knows for reading documents with an OpenAI-compatible provider (ADR-0063 section 5, point 3 and the owner's answer 2).
 * A table in code: no network call, nothing stored. For a known host the consent takes provider name, countries and the storage statement from here,
 * so that the person confirms what MARIE checked and wrote down, not what an input says. A statement is the provider's own claim as MARIE read it on
 * `checkedOn`; nobody with legal training has read it.
 */
import { ReceiptError } from './repository.js';

export interface ExtractionDestinationModel {
  readonly id: string;
  readonly label: string;
  /** The `reasoning_effort` to send with this model; null: none is sent. */
  readonly reasoningEffort: string | null;
  readonly readsImages: boolean;
}

export interface ExtractionDestination {
  readonly id: string;
  readonly providerName: string;
  /** The base URL the setting stores (`url`). */
  readonly baseUrl: string;
  /** The host of `baseUrl`, lower case: a consent is bound to it. */
  readonly host: string;
  /** The countries where requests are processed, by name (English): a person reads them in the consent. (The country-neutral packages carry no country code literals.) */
  readonly countries: readonly string[];
  /** One English sentence: what the provider says about storing prompts and outputs. */
  readonly storageStatement: string;
  /** The day MARIE's text was compared with the sources. */
  readonly checkedOn: string;
  readonly sources: readonly string[];
  readonly models: readonly ExtractionDestinationModel[];
}

export const EXTRACTION_DESTINATIONS: readonly ExtractionDestination[] = [
  {
    id: 'hetzner',
    providerName: 'Hetzner Online GmbH',
    baseUrl: 'https://inference.hetzner.com/v1',
    host: 'inference.hetzner.com',
    countries: ['Germany', 'Finland'],
    storageStatement:
      'Hetzner says it processes requests only on its own servers in Germany and Finland and does not store prompts and outputs or use them to train models; it keeps technical data (IP address, model, request settings, token counts) for 90 days, and acts as a data processor under an agreement the customer concludes in the Hetzner account.',
    checkedOn: '2026-12-19',
    sources: [
      'https://docs.hetzner.com/ai/inference-api/data-protection/',
      'https://docs.hetzner.com/ai/inference-api/overview/',
      'https://www.hetzner.com/legal/privacy-policy/',
      'https://docs.hetzner.com/ai/inference-api/models/models-and-licences/',
    ],
    models: [
      { id: 'zai-org/GLM-5.3-Flash', label: 'GLM 5.3 Flash', reasoningEffort: 'low', readsImages: true },
      { id: 'Qwen/Qwen4-35B-A3B', label: 'Qwen4 35B A3B', reasoningEffort: 'none', readsImages: true },
    ],
  },
];

/** The known destination whose host is `host` (case ignored), if any. */
export const destinationForHost = (host: string): ExtractionDestination | undefined => EXTRACTION_DESTINATIONS.find((destination) => destination.host === host.toLowerCase());

/** How far an address reaches (the classes of the client in `@marie/extraction`): `public` needs https and a consent. */
export type ExtractionNetwork = 'loopback' | 'private' | 'public';

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u;

/** The kind of a host name or address literal as written in a URL (`hostname`, brackets kept for IPv6): a name is judged by the person's statement, not by DNS. */
export function networkOfHost(hostname: string, trustedNetwork: boolean): ExtractionNetwork {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host === '[::1]') return 'loopback';
  const v4 = IPV4.exec(host);
  if (v4 !== null) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127) return 'loopback';
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a === 0) return 'private';
    return 'public';
  }
  if (host.startsWith('[')) {
    const inner = host.slice(1, -1);
    if (/^f[cd][0-9a-f]{2}:/u.test(inner) || /^fe[89ab][0-9a-f]:/u.test(inner)) return 'private';
    return 'public';
  }
  // A name: the person says whether it is a machine of their own network (it is then reached through private addresses only).
  return trustedNetwork ? 'private' : 'public';
}

const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/u;

/** What a consent stores of a public host: MARIE's own words for one it knows, else those of the person. Used by the consent for documents and by that of the calculator. */
export function publicHostFacts(input: { readonly host: string; readonly providerName?: string | undefined; readonly country?: string | undefined; readonly storageStatement?: string | undefined }): {
  host: string;
  providerName: string;
  country: string;
  storageStatement: string;
} {
  const host = input.host.toLowerCase();
  if (!HOSTNAME.test(host) || networkOfHost(host, false) !== 'public' || host.length > 253) {
    throw new ReceiptError('invalid_input', 'The host is the name of a public server without scheme, port or path (for example inference.hetzner.com).');
  }
  const known = destinationForHost(host);
  if (known !== undefined) return { host, providerName: known.providerName, country: known.countries.join(', '), storageStatement: known.storageStatement };
  if (input.providerName === undefined || input.country === undefined || input.storageStatement === undefined) {
    throw new ReceiptError('invalid_input', 'For a host MARIE does not know, give providerName, country and storageStatement.');
  }
  return { host, providerName: input.providerName, country: input.country, storageStatement: input.storageStatement };
}
