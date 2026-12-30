/**
 * Where the calculator may ask (ADR-0079 sections 6 and 7). It uses the provider the organization has set up for reading, with a model, ticks and a consent of its own.
 * Every question goes through `placeOf` when it is asked, not when it was ordered: a tick that was taken away or a consent that was withdrawn holds for questions that wait.
 */
import type { HandlerContext } from '@marie/core';
import { CALCULATION_KINDS, CALCULATION_STORE, type CalculationKind, type CalculationSettingRecord } from '@marie/invoicing';
import { EXTRACTION_SETTING_STORE, hostOf, networkOfHost, type ExtractionNetwork } from '@marie/receipts';

export interface ProviderAddress {
  readonly provider: 'ollama' | 'openai_compatible';
  readonly url: string;
  readonly host: string;
  readonly network: ExtractionNetwork;
  readonly trustedNetwork: boolean;
}

export interface ModelPlace extends ProviderAddress {
  readonly model: string;
  readonly reasoningEffort: string | null;
  readonly send: readonly CalculationKind[];
}

/** Why no model is asked. */
export const NOT_ASKED = ['calculator_off', 'calculator_provider_changed', 'calculation_consent_needed', 'calculator_unavailable'] as const;
export type NotAsked = (typeof NOT_ASKED)[number];

export const NOT_ASKED_MESSAGES: Readonly<Record<NotAsked, string>> = {
  calculator_off: 'The calculator asks no model: the owner has not turned it on (calculation_settings.set). The lines can be filled in by hand.',
  calculator_provider_changed: 'The provider of the organization is another one since the calculator was set up. The owner has to set the calculator again (calculation_settings.set).',
  calculation_consent_needed: 'The text of projects may go to a public host only after a person has confirmed it for this host and these kinds of data (calculation_consent.give). The consent for receipts does not count.',
  calculator_unavailable: 'This server cannot ask a model.',
};

export const EMPTY_SETTING: CalculationSettingRecord = {
  state: 'off', provider: null, url: null, trustedNetwork: false, model: null, reasoningEffort: null, send: [], sendHost: null, consent: null, surchargeBp: 0, reserveBp: 0, rules: [],
};

export const settingOf = async (context: HandlerContext): Promise<CalculationSettingRecord> => (await context.tx.get(CALCULATION_STORE).setting()) ?? EMPTY_SETTING;

export function addressOf(from: { readonly provider: 'ollama' | 'openai_compatible'; readonly url: string; readonly trustedNetwork: boolean }): ProviderAddress | undefined {
  const host = hostOf(from.url);
  return host === null ? undefined : { ...from, host, network: networkOfHost(host, from.trustedNetwork) };
}

/** The provider set up for reading; undefined while there is none. */
export async function readingAddress(context: HandlerContext): Promise<ProviderAddress | undefined> {
  const reading = await context.tx.tryGet?.(EXTRACTION_SETTING_STORE)?.current();
  return reading === undefined || reading.state === 'off' || reading.url === null ? undefined : addressOf({ provider: reading.state, url: reading.url, trustedNetwork: reading.trustedNetwork });
}

export const consentCovers = (setting: Pick<CalculationSettingRecord, 'consent'>, host: string, send: readonly CalculationKind[]): boolean =>
  setting.consent !== null && setting.consent.host === host && send.every((kind) => setting.consent?.send.includes(kind));

/**
 * Where the calculator asks now, or why not. The address is its own copy: reading that is turned off (a consent for receipts withdrawn, say) leaves the calculator as it is,
 * reading that moved to another provider stops it, so that a text never goes to a host nobody chose for it.
 */
export async function placeOf(context: HandlerContext, setting: CalculationSettingRecord): Promise<ModelPlace | NotAsked> {
  const { provider, url, model } = setting;
  if (setting.state === 'off' || provider === null || url === null || model === null) return 'calculator_off';
  const address = addressOf({ provider, url, trustedNetwork: setting.trustedNetwork });
  if (address === undefined) return 'calculator_off';
  const reading = await readingAddress(context);
  if (reading !== undefined && (reading.provider !== provider || reading.url !== url)) return 'calculator_provider_changed';
  const send = setting.sendHost === address.host ? setting.send : [];
  if (address.network === 'public' && !consentCovers(setting, address.host, send)) return 'calculation_consent_needed';
  return { ...address, model, reasoningEffort: setting.reasoningEffort, send };
}

/** The ticks a host starts with: all in the own network, none for a public one (ADR-0007: no choice is made for the person). */
export const startingKinds = (address: ProviderAddress): readonly CalculationKind[] => (address.network === 'public' ? [] : CALCULATION_KINDS);

/**
 * What the benchmark says of a model with these ticks, for the prompt in use (docs/spikes/0048-calculator-benchmark-results): the local Qwen4 35B passed with the names of the
 * items, with and without rules. It did not without the names, nor with prices and percentages on top. Any other combination was not measured, and none is called passed for that.
 */
export function measuredResult(provider: ProviderAddress['provider'], model: string, send: readonly CalculationKind[]): 'passed' | 'not_passed' | 'not_measured' {
  if (provider !== 'ollama' || !/qwen4-35b-a3b/iu.test(model)) return 'not_measured';
  if (!send.includes('item_names')) return 'not_passed';
  const further = send.filter((kind) => kind !== 'item_names' && kind !== 'rules');
  if (further.length === 0) return 'passed';
  return further.length === 2 && further.includes('item_prices') && further.includes('percentages') ? 'not_passed' : 'not_measured';
}
