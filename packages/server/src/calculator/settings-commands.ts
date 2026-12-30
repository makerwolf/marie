/**
 * How an organization calculates (ADR-0079 sections 4, 6 and 7): the model, what it may see, the surcharge, the reserve and the rules, and the consent for a public host.
 *
 * `calculation_settings:write` belongs to the owner. An agent may hold it, and `calculation_settings.set` then waits for a person; it can never add a kind of data for a public
 * host, because only the consent does that, and the consent is for people only.
 */
import { DomainError, defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { CALCULATION_KINDS, CALCULATION_STORE, type CalculationSettingRecord } from '@marie/invoicing';
import { networkOfHost, openedProviderToken, publicHostFacts, type ReceiptCommandOptions } from '@marie/receipts';
import { z } from 'zod';
import { MODEL_LIST_FAILURES, type CalculatorJob } from './job.js';
import { NOT_ASKED, NOT_ASKED_MESSAGES, addressOf, consentCovers, measuredResult, placeOf, readingAddress, settingOf, startingKinds, type ProviderAddress } from './setting.js';

const kinds = z.array(z.enum(CALCULATION_KINDS)).max(CALCULATION_KINDS.length).transform((given) => CALCULATION_KINDS.filter((kind) => given.includes(kind)));
export const basisPoints = z.int().min(0).max(100_000);

const settingOutput = z.object({
  state: z.enum(['off', 'on']),
  provider: z.enum(['ollama', 'openai_compatible']).nullable(),
  url: z.string().nullable(),
  model: z.string().nullable(),
  reasoningEffort: z.string().nullable(),
  /** The kinds of data that go to the model beside the text and the answers. */
  send: z.array(z.enum(CALCULATION_KINDS)),
  surchargeBp: z.int(),
  reserveBp: z.int(),
  rules: z.array(z.string()),
});

const consentOutput = z.object({
  providerName: z.string(),
  host: z.string(),
  country: z.string(),
  storageStatement: z.string(),
  agreementConcluded: z.literal(true),
  send: z.array(z.enum(CALCULATION_KINDS)),
  givenAt: z.string(),
  givenBy: z.string(),
});

const shown = (setting: CalculationSettingRecord): z.output<typeof settingOutput> => ({
  state: setting.state,
  provider: setting.provider,
  url: setting.url,
  model: setting.model,
  reasoningEffort: setting.reasoningEffort,
  send: [...setting.send],
  surchargeBp: setting.surchargeBp,
  reserveBp: setting.reserveBp,
  rules: [...setting.rules],
});

const consentShown = (setting: CalculationSettingRecord): z.output<typeof consentOutput> | null => (setting.consent === null ? null : { ...setting.consent, send: [...setting.consent.send] });

const setInput = z
  .object({
    /** `on`: ask the model `model` of the provider the organization has set up for reading. `off`: ask none; surcharge, reserve and rules stay. */
    state: z.enum(['off', 'on']).optional(),
    model: z.string().trim().min(1).max(300).optional(),
    /** For an OpenAI-compatible provider: the reasoning effort to send; null: none. */
    reasoningEffort: z.string().trim().regex(/^[a-z][a-z_-]{0,31}$/u).nullable().optional(),
    /** All kinds of data the model may see; those that are missing are taken away. */
    send: kinds.optional(),
    /** On what is bought, in hundredths of a percent (2000 is 20 %). */
    surchargeBp: basisPoints.optional(),
    /** On working time, in hundredths of a percent. */
    reserveBp: basisPoints.optional(),
    /** Rules in words, one each ("Anfahrt ab 20 km verrechnen"). */
    rules: z.array(z.string().trim().min(1).max(300)).max(30).optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined), { message: 'Give at least one field to change.' });

/** What a change would store, or the refusal. No network. */
async function planned(input: z.output<typeof setInput>, before: CalculationSettingRecord, context: HandlerContext): Promise<{ readonly next: Omit<CalculationSettingRecord, 'consent'>; readonly address: ProviderAddress | undefined }> {
  const { consent: _consent, ...stored } = before;
  const percentages = { surchargeBp: input.surchargeBp ?? before.surchargeBp, reserveBp: input.reserveBp ?? before.reserveBp, rules: input.rules ?? before.rules };
  const state = input.state ?? before.state;
  if (state === 'off') {
    if (input.model !== undefined || (input.reasoningEffort ?? null) !== null) throw new DomainError('invalid_input', 'A model is chosen together with the state on.');
    if (input.send !== undefined && input.send.some((kind) => !before.send.includes(kind))) throw new DomainError('invalid_input', 'What a model may see is chosen together with the state on.');
    return { next: { ...stored, ...percentages, state, provider: null, url: null, trustedNetwork: false, model: null, reasoningEffort: null, send: input.send ?? before.send }, address: undefined };
  }
  // The address changes only when the model setting is touched: a new surcharge must not send texts to another host.
  const touched = input.state === 'on' || input.model !== undefined || input.reasoningEffort !== undefined;
  const own = before.provider === null || before.url === null ? undefined : addressOf({ provider: before.provider, url: before.url, trustedNetwork: before.trustedNetwork });
  const address = touched ? ((await readingAddress(context)) ?? own) : own;
  if (address === undefined) throw new DomainError('calculator_no_provider', 'The calculator uses the provider the organization has set up for reading receipts, and there is none (extraction_settings.set).');
  const model = input.model ?? before.model;
  if (model === null) throw new DomainError('invalid_input', 'Give the model the calculator should ask (calculation_settings.check lists them).');
  const reasoningEffort = input.reasoningEffort !== undefined ? input.reasoningEffort : before.reasoningEffort;
  if (address.provider === 'ollama' && input.reasoningEffort != null) throw new DomainError('invalid_input', 'An Ollama takes no reasoningEffort.');
  const send = input.send ?? (before.sendHost === address.host ? before.send : startingKinds(address));
  if (address.network === 'public' && (!consentCovers(before, address.host, send) || send.some((kind) => before.sendHost !== address.host || !before.send.includes(kind)))) {
    throw new DomainError('calculation_consent_needed', NOT_ASKED_MESSAGES.calculation_consent_needed);
  }
  return {
    next: { ...percentages, state, provider: address.provider, url: address.url, trustedNetwork: address.trustedNetwork, model, reasoningEffort: address.provider === 'ollama' ? null : reasoningEffort, send, sendHost: address.host },
    address: touched ? address : undefined,
  };
}

export function registerCalculationSettingsCommands(registry: CommandRegistry, job: CalculatorJob | undefined, tokenOptions: Pick<ReceiptCommandOptions, 'tokenSealer'>): void {
  const store = (context: HandlerContext) => context.tx.get(CALCULATION_STORE);

  registry.register(
    defineCommand({
      name: 'calculation_settings.get',
      description:
        'Read how this organization calculates (ADR-0079): state (on: a model takes a told project apart; off: the lines are filled in by hand), provider, url, model, send (the kinds of data the model sees beside the text and the answers: item_names, item_descriptions, item_prices, rules, percentages), ' +
        'surchargeBp on bought material and reserveBp on working time (hundredths of a percent, applied by MARIE and never by the model) and the rules in words. Also: notAsked (null, or why no model is asked now: calculator_off, calculator_provider_changed, calculation_consent_needed, calculator_unavailable), ' +
        'providerAvailable (the provider set up for reading receipts, which the calculator would use; null: none), onThisMachine and publicHost (where the text goes), measured (what the benchmark says of this model with these kinds: passed, not_passed, not_measured), consent and usageThisMonth (questions and tokens of this calendar month in UTC, apart from the reading of receipts).',
      input: z.object({}),
      output: settingOutput.extend({
        notAsked: z.enum(NOT_ASKED).nullable(),
        providerAvailable: z.object({ provider: z.enum(['ollama', 'openai_compatible']), url: z.string(), host: z.string(), publicHost: z.boolean() }).nullable(),
        onThisMachine: z.boolean(),
        publicHost: z.boolean(),
        measured: z.enum(['passed', 'not_passed', 'not_measured']).nullable(),
        consent: consentOutput.nullable(),
        usageThisMonth: z.object({ runs: z.int(), tokensIn: z.int(), tokensOut: z.int() }),
      }),
      scope: 'estimates:read',
      risk: 'read',
      handler: async (_input, context) => {
        const setting = await settingOf(context);
        const place = await placeOf(context, setting);
        const available = await readingAddress(context);
        const own = setting.provider === null || setting.url === null ? undefined : addressOf({ provider: setting.provider, url: setting.url, trustedNetwork: setting.trustedNetwork });
        return {
          ...shown(setting),
          notAsked: typeof place === 'string' ? place : job === undefined ? 'calculator_unavailable' : null,
          providerAvailable: available === undefined ? null : { provider: available.provider, url: available.url, host: available.host, publicHost: available.network === 'public' },
          onThisMachine: own?.network === 'loopback',
          publicHost: own?.network === 'public',
          measured: setting.provider === null || setting.model === null ? null : measuredResult(setting.provider, setting.model, setting.send),
          consent: consentShown(setting),
          usageThisMonth: { ...(await store(context).usageSince(new Date(Date.UTC(context.now.getUTCFullYear(), context.now.getUTCMonth(), 1)))) },
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'calculation_settings.check',
      description:
        'List the models the calculator could ask (owner only): those of the provider the organization has set up for reading receipts, or, while reading is off, of the one the calculator uses. A model for this needs no eyes, so the list is longer than that of extraction_settings.check; models Ollama would run in its cloud are left out. ' +
        'Sends no text, only the stored token to its own provider. Answers ok with models (name, measured: passed, not_passed or not_measured in the benchmark when it sees the names of the items and the rules, and neither prices nor percentages) or failed with a reason: address_not_allowed, unreachable, timeout, provider_error, provider_auth or busy. Refused: calculator_no_provider.',
      input: z.object({}),
      output: z.discriminatedUnion('status', [
        z.object({ status: z.literal('ok'), provider: z.enum(['ollama', 'openai_compatible']), host: z.string(), models: z.array(z.object({ name: z.string(), measured: z.enum(['passed', 'not_passed', 'not_measured']) })) }),
        z.object({ status: z.literal('failed'), provider: z.enum(['ollama', 'openai_compatible']), host: z.string(), reason: z.enum(MODEL_LIST_FAILURES) }),
      ]),
      scope: 'calculation_settings:write',
      risk: 'read',
      handler: async (_input, context) => {
        const setting = await settingOf(context);
        const address = (await readingAddress(context)) ?? (setting.provider === null || setting.url === null ? undefined : addressOf({ provider: setting.provider, url: setting.url, trustedNetwork: setting.trustedNetwork }));
        if (address === undefined) throw new DomainError('calculator_no_provider', 'There is no provider yet: the calculator uses the one set up for reading receipts (extraction_settings.set).');
        if (job === undefined) throw new DomainError('calculator_unavailable', NOT_ASKED_MESSAGES.calculator_unavailable);
        const list = await job.models(address, await openedProviderToken(context, tokenOptions));
        const { provider, host } = address;
        return list.status === 'failed' ? { ...list, provider, host } : { status: 'ok' as const, provider, host, models: list.models.map((name) => ({ name, measured: measuredResult(provider, name, ['item_names']) })) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'calculation_settings.set',
      description:
        'Change how this organization calculates (owner only; an agent needs a person\'s approval). Only the fields given change. state on with model: a told project goes to this model of the provider the organization has set up for reading receipts (same address, same token). ' +
        'send: all kinds of data the model may see beside the text and the answers: item_names (without them the model leaves the item open and MARIE proposes one by the words), item_descriptions, item_prices (only so that it can tell items apart: a price never comes from a model), rules, percentages. ' +
        'When send is not given for a new host, a model on this machine or in the own network starts with all of them and a public host with none. For a public host a kind is added only by a person with calculation_consent.give; taking one away works here and holds from the next question on, also for those that wait. ' +
        'surchargeBp, reserveBp and rules hold for new calculations and work without a model. Refused: calculator_no_provider, calculation_consent_needed, calculator_model_unavailable (this Ollama has no such model of its own), invalid_input.',
      input: setInput,
      output: z.object({ previous: settingOutput, current: settingOutput }),
      scope: 'calculation_settings:write',
      // It decides where the text of projects is sent: a person releases a change by an agent.
      risk: 'irreversible',
      // Rules are texts of the person and can name somebody; the audit log is kept for good.
      auditInput: ({ rules, ...input }) => ({ ...input, ...(rules !== undefined && { rules: rules.length }) }),
      auditOutput: ({ previous, current }) => ({ previous: { ...previous, rules: previous.rules.length }, current: { ...current, rules: current.rules.length } }),
      handler: async (input, context) => {
        const before = await settingOf(context);
        const { next, address } = await planned(input, before, context);
        if (address?.provider === 'ollama') {
          if (job === undefined) throw new DomainError('calculator_unavailable', NOT_ASKED_MESSAGES.calculator_unavailable);
          const list = await job.models(address, undefined);
          if (list.status === 'failed') throw new DomainError('calculator_model_unavailable', `The Ollama at ${address.host} could not be asked for its models (${list.reason}).`);
          const listed = list.models.find((name) => name === next.model || name === `${next.model}:latest`);
          if (listed === undefined) throw new DomainError('calculator_model_unavailable', 'This Ollama has no such model of its own. Choose one that calculation_settings.check lists.');
          return { previous: shown(before), current: shown(await store(context).saveSetting({ ...next, model: listed })) };
        }
        return { previous: shown(before), current: shown(await store(context).saveSetting(next)) };
      },
      preview: async (input, context) => {
        const before = await settingOf(context);
        return { wouldChange: { from: shown(before), to: shown({ ...(await planned(input, before, context)).next, consent: null }) } };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'calculation_consent.give',
      description:
        'Give the consent to send the texts of projects to one public host (people only, owner only). It is apart from the consent for receipts: neither counts for the other. Input: host, agreementConcluded (must be true: the person says that the data processing agreement with the provider is concluded; MARIE cannot check it), ' +
        'send (all kinds of data that may go along with the text and the answers; these are the ticks from then on) and, for a host MARIE does not know, providerName, country and storageStatement. A further kind needs a new consent. The calculator itself is turned on with calculation_settings.set.',
      input: z.object({
        host: z.string().trim().min(1).max(253),
        providerName: z.string().trim().min(1).max(200).optional(),
        country: z.string().trim().min(1).max(100).optional(),
        storageStatement: z.string().trim().min(1).max(1000).optional(),
        agreementConcluded: z.boolean(),
        send: kinds,
      }),
      output: consentOutput,
      scope: 'calculation_settings:write',
      risk: 'irreversible',
      actors: ['user'],
      handler: async (input, context) => {
        if (!input.agreementConcluded) throw new DomainError('invalid_input', 'The consent needs the statement that the data processing agreement is concluded (agreementConcluded true).');
        const facts = publicHostFacts(input);
        const { consent: _consent, ...setting } = await settingOf(context);
        // The ticks of a calculator that asks another host stay with that host.
        const elsewhere = setting.state === 'on' && setting.sendHost !== facts.host;
        if (elsewhere) throw new DomainError('invalid_input', `The calculator asks ${setting.sendHost ?? 'another host'} now. Turn it off before you give a consent for another host.`);
        await store(context).saveSetting({ ...setting, send: input.send, sendHost: facts.host });
        return consentShown(await store(context).saveConsent({ ...facts, agreementConcluded: true, send: input.send })) as z.output<typeof consentOutput>;
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'calculation_consent.withdraw',
      description:
        'Withdraw the consent to send the texts of projects to a public host (people only, owner only). When the calculator asks that host it is turned off in the same step, and questions that wait are not sent. What was sent before is not taken back. Surcharge, reserve and rules stay, and so does the consent for receipts.',
      input: z.object({}),
      output: z.object({ withdrawn: z.boolean(), current: settingOutput }),
      scope: 'calculation_settings:write',
      risk: 'irreversible',
      actors: ['user'],
      handler: async (_input, context) => {
        const { consent, ...setting } = await settingOf(context);
        if (consent === null) return { withdrawn: false, current: shown({ ...setting, consent }) };
        const uses = setting.sendHost === consent.host;
        const asksThere = uses && setting.state === 'on' && setting.url !== null && networkOfHost(consent.host, setting.trustedNetwork) === 'public';
        if (uses) await store(context).saveSetting({ ...setting, send: [], ...(asksThere && { state: 'off' as const, provider: null, url: null, trustedNetwork: false, model: null, reasoningEffort: null }) });
        return { withdrawn: true, current: shown(await store(context).saveConsent(null)) };
      },
    }),
  );
}
