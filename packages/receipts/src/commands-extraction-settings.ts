/**
 * The setting that decides whether and how an organization reads documents with a model (ADR-0056), and the command that reads the receipts
 * that wait in the inbox.
 *
 * Scopes: `extraction_settings:write` (`check`, `set`) belongs to the role owner only (catalog `OWNER_ONLY_SCOPES`); it is not a human-only scope: an agent may
 * hold it, and `extraction_settings.set` is `irreversible`, so a person approves it (the approval names old and new state, address and model: the address
 * decides where the documents of the organization are sent). Reading the setting is `receipts:read`, queuing the inbox `receipts:write`.
 *
 * Nothing of a document and no text of a provider's error reaches an output, an error or the audit log: a failed probe is a code.
 */
import { COMMIT_HOOKS, defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import { MODEL_READABLE_TYPES, noProviderMessage, openedToken, ownIdentityOf, personOf, readingSetting, repository, type ModelExtractionRequest, type ReceiptCommandOptions } from './commands-shared.js';
import { EXTRACTION_DESTINATIONS, destinationForHost, networkOfHost } from './extraction-destinations.js';
import { EXTRACTION_SETTING_STORE, PROBE_FAILURES, PROVIDER_CHECK_FAILURES, hostOf, viewOf, withDefaultTag, type ExtractionSettingRecord, type ProbeResult } from './extraction-setting.js';
import { PAUSING_FAILURE_CODES } from './extraction.js';
import { EXTRACTION_TOKEN_STORE, type ExtractionTokenRepository, type ExtractionTokenSealer } from './extraction-token.js';
import { ReceiptError, type ReceiptErrorCode } from './repository.js';

/** Most receipts `receipt.extract_inbox` queues in one call. */
export const EXTRACT_INBOX_LIMIT = 200;

const settingOutput = z.object({
  /** `undecided`: nothing was chosen yet (no stored setting). */
  state: z.enum(['undecided', 'off', 'ollama', 'openai_compatible']),
  url: z.string().nullable(),
  model: z.string().nullable(),
  trustedNetwork: z.boolean(),
  /** For `openai_compatible`: the reasoning effort sent with a request; null: none. */
  reasoningEffort: z.string().nullable(),
});

const consentOutput = z.object({
  providerName: z.string(),
  /** The host the consent is for (a consent is for one host). */
  host: z.string(),
  country: z.string(),
  storageStatement: z.string(),
  agreementConcluded: z.literal(true),
  givenAt: z.string(),
  /** The id of the person who gave it. */
  givenBy: z.string(),
});

const destinationOutput = z.object({
  id: z.string(),
  providerName: z.string(),
  baseUrl: z.string(),
  host: z.string(),
  countries: z.array(z.string()),
  storageStatement: z.string(),
  checkedOn: z.string(),
  sources: z.array(z.string()),
  models: z.array(z.object({ id: z.string(), label: z.string(), reasoningEffort: z.string().nullable(), readsImages: z.boolean() })),
});

/** An address is this machine when it is a loopback literal or `localhost` (the only loopback forms the extractor allows). */
export function onThisMachine(url: string | null): boolean {
  if (url === null) return false;
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '[::1]' || host === '127.0.0.1';
  } catch {
    return false;
  }
}

const shown = (record: ExtractionSettingRecord | undefined): z.output<typeof settingOutput> => ({
  state: viewOf(record),
  url: record?.url ?? null,
  model: record?.model ?? null,
  trustedNetwork: record?.trustedNetwork ?? false,
  reasoningEffort: record?.reasoningEffort ?? null,
});

const consentShown = (record: ExtractionSettingRecord | undefined): z.output<typeof consentOutput> | null => (record?.externalConsent === null || record?.externalConsent === undefined ? null : { ...record.externalConsent });

const probeOutput = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    /** True for a loopback address: documents do not leave this machine. */
    onThisMachine: z.boolean(),
    /** The models that are installed there, local and able to read images. */
    models: z.array(z.object({ name: z.string() })),
    /** Whether the stored model is among them; null when the probed address is not the stored one (or nothing is stored). */
    storedModelUsable: z.boolean().nullable(),
  }),
  z.object({
    status: z.literal('failed'),
    reason: z.enum(PROBE_FAILURES),
    onThisMachine: z.boolean(),
    storedModelUsable: z.null(),
  }),
]);

const stepOutput = z.enum(['ok', 'skipped', ...PROVIDER_CHECK_FAILURES]);

/** The check of an OpenAI-compatible provider (the stored setting): three steps, each `ok`, `skipped` or the code that failed. */
const providerCheckOutput = z.object({
  provider: z.literal('openai_compatible'),
  status: z.enum(['ok', 'failed']),
  /** The code of the first step that did not pass; null when `status` is ok. */
  reason: z.enum(PROVIDER_CHECK_FAILURES).nullable(),
  /** True for a loopback address: documents do not leave this machine. */
  onThisMachine: z.boolean(),
  /** The models of the provider's list, two ids of one model shown once (the id spelled as MARIE's table of destinations has it, else the first). Empty when the list could not be read. */
  models: z.array(z.object({ name: z.string() })),
  /** Whether the stored model is in the list; null when the list could not be read. */
  storedModelUsable: z.boolean().nullable(),
  /** `models`: the list could be read with the token; `model`: the stored model is in it; `reading`: a small invented page was read with the real prompt and schema and its gross total was found. */
  steps: z.object({ models: stepOutput, model: stepOutput, reading: stepOutput }),
  /** What the test reading cost, as the provider reported it; null when nothing was answered. */
  usage: z.object({ prompt: z.int().nullable(), cached: z.int().nullable(), completion: z.int().nullable(), reasoning: z.int().nullable() }).nullable(),
});

const checkOutput = z.union([providerCheckOutput, probeOutput]);

const MESSAGES: Readonly<Record<(typeof PROBE_FAILURES)[number], string>> = {
  address_not_allowed: 'This address is not allowed. Use http:// with this machine (127.0.0.1, localhost) or a machine in your own network (a private address, or a name that resolves to one), without a user name or password.',
  unreachable: 'Nothing answered at this address. Is Ollama running there? Inside Docker, 127.0.0.1 is the container itself, not the machine it runs on: use http://host.docker.internal:11434 with Docker Desktop, or the address of the machine in your network on a Linux server (Ollama must listen on it, OLLAMA_HOST=0.0.0.0).',
  timeout: 'The address did not answer in time.',
  provider_error: 'The address answered, but not like Ollama.',
  no_vision_model: 'Ollama answered, but has no model here that can read images. Install one yourself (ollama pull); MARIE never downloads models.',
  busy: 'Too many calls to other servers are running at the moment. Try again in a minute.',
};

const refusal = (reason: (typeof PROBE_FAILURES)[number]): ReceiptError => new ReceiptError(`extraction_${reason}` as ReceiptErrorCode, MESSAGES[reason]);

/** The origin of an address as it is stored and probed; an address that is no URL is not allowed. */
function normalizedUrl(url: string): string {
  try {
    const parsed = new URL(url.trim());
    // The origin would drop a user name and a password silently; the extractor refuses them, so do not store the address without them.
    if (parsed.origin === 'null' || parsed.username !== '' || parsed.password !== '') throw new Error('not an address');
    return parsed.origin;
  } catch {
    throw refusal('address_not_allowed');
  }
}

/** A base URL as it is stored for `openai_compatible`: scheme, host, port and path (for example `/v1`), no credentials, query or fragment, no trailing slash. */
function normalizedBaseUrl(url: string): URL {
  try {
    const parsed = new URL(url.trim());
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '' || parsed.hostname === '') throw new Error('not an address');
    return parsed;
  } catch {
    throw refusal('address_not_allowed');
  }
}

const baseUrlText = (parsed: URL): string => `${parsed.origin}${parsed.pathname.replace(/\/+$/u, '')}`;

const sameModel = (listed: string, wanted: string): boolean => listed === wanted || listed === withDefaultTag(wanted);

const setInput = z.object({
  state: z.enum(['off', 'ollama', 'openai_compatible']),
  /** For `ollama`: the address of Ollama, http://host:port (this machine, or a machine of your own network). For `openai_compatible`: the base URL, for example https://inference.hetzner.com/v1. */
  url: z.string().trim().min(1).max(500).optional(),
  /** For `ollama`: the tag of a model that the check of `extraction_settings.check` listed. */
  model: z.string().trim().min(1).max(300).optional(),
  /** For `ollama` at an address that is not this machine: true says that the machine is yours and the network trusted (documents travel there unencrypted, Ollama has no sign-in). */
  trustedNetwork: z.boolean().optional(),
  /** For `openai_compatible`: the reasoning effort to send (for example `none`, `low`); left out: none is sent. */
  reasoningEffort: z.string().trim().regex(/^[a-z][a-z_-]{0,31}$/u).optional(),
});

const consentInput = z.object({
  /** The host the consent is for, without scheme, port or path (for example inference.hetzner.com). */
  host: z.string().trim().min(1).max(253),
  /** Needed for a host MARIE does not know; for a known host MARIE's own text is stored and this is ignored. */
  providerName: z.string().trim().min(1).max(200).optional(),
  country: z.string().trim().min(1).max(100).optional(),
  storageStatement: z.string().trim().min(1).max(1000).optional(),
  /** The person says that the data processing agreement with the provider is concluded; MARIE cannot check it. Must be true. */
  agreementConcluded: z.boolean(),
});

const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/u;

const tokenInput = z.object({
  /** The provider's token: 1 to 512 printable characters, no spaces inside. Sealed; never returned, logged or named in an error. */
  token: z.string().trim().min(1).max(512).regex(/^[\x21-\x7e]+$/u, { message: 'The token has printable characters without spaces only.' }),
});

const tokenOutput = z.object({ tokenConfigured: z.boolean(), tokenSetAt: z.string().nullable() });

/**
 * What the state `openai_compatible` would store for an input, or the refusal. No network: the host is judged by its form and by the consent stored.
 * Also run before an agent's request is queued, so that a request that cannot succeed is refused at once (`preview_failed`) and not left waiting for a person.
 */
function openAiPlan(input: z.output<typeof setInput>, before: ExtractionSettingRecord | undefined): { url: string | null; model: string | null; trustedNetwork: boolean; reasoningEffort: string | null } {
  if (input.url === undefined || input.model === undefined) throw new ReceiptError('invalid_input', 'The state openai_compatible needs url and model.');
  const parsed = normalizedBaseUrl(input.url);
  const host = parsed.hostname.toLowerCase();
  const consent = before?.externalConsent ?? null;
  // A host MARIE knows, or one a person gave a consent for, is a public provider: "my own network" does not apply to it.
  if (input.trustedNetwork === true && (destinationForHost(host) !== undefined || consent?.host === host)) throw refusal('address_not_allowed');
  const network = networkOfHost(host, input.trustedNetwork === true);
  let trustedNetwork = false;
  if (network === 'public') {
    if (parsed.protocol !== 'https:') throw new ReceiptError('extraction_address_not_allowed', 'A public host needs https://.');
    if (consent === null || consent.host !== host) {
      throw new ReceiptError(
        'extraction_consent_needed',
        'Documents may go to a public host only after a person has confirmed it for exactly this host (extraction_consent.give): the provider, the country of processing, what it says about storage, and that the data processing agreement is concluded.',
      );
    }
  } else if (network === 'private') {
    if (input.trustedNetwork !== true) {
      throw new ReceiptError('extraction_trust_needed', 'An address that is not this machine needs your statement that the machine is yours and the network trusted (trustedNetwork true).');
    }
    trustedNetwork = true;
  }
  return { url: baseUrlText(parsed), model: input.model.trim(), trustedNetwork, reasoningEffort: input.reasoningEffort ?? null };
}

export function registerExtractionSettingsCommands(registry: CommandRegistry, extraction: ReceiptCommandOptions['extraction'], options: ReceiptCommandOptions = {}): void {
  const store = (context: HandlerContext) => context.tx.get(EXTRACTION_SETTING_STORE);
  const tokens = (context: HandlerContext): ExtractionTokenRepository | undefined => context.tx.tryGet?.(EXTRACTION_TOKEN_STORE);

  registry.register(
    defineCommand({
      name: 'extraction_settings.get',
      description:
        'Read how this organization reads documents with a model: state (undecided: nothing chosen yet; off: chosen to work without; ollama: an address and the tag of a vision model; openai_compatible: the base URL and the name of a model of an OpenAI-compatible provider, a public host only with a consent), url, model, reasoningEffort, ' +
        'onThisMachine (a loopback address: documents do not leave this machine), trustedNetwork (the statement that a machine of the own network is trusted), textRecognition (whether the server recognises the text of scans and photos itself: the rules read it and the values of the model are checked against it; without a model, photos and scans are read by the rules only when it is true) and inboxWaiting ' +
        '(receipts in the inbox with a document a model can read and no run yet: what receipt.extract_inbox would read). Also: externalConsent (the consent a person gave to send documents to one public host: provider, host, country, storage statement, when and by whom; null if none), ' +
        'tokenConfigured and tokenSetAt (whether a person stored the provider\'s token; the token is never shown), paused (null, or code provider_auth, model_unavailable or provider_budget with the time since which the model lane is paused: documents are read by the rules only until the setting is saved, a token is stored or a check passes), ' +
        'usageThisMonth (null, or the runs of this calendar month in UTC that named a provider host with the token counts the provider reported: prompt, cached, completion, reasoning; no price) and destinations (the providers MARIE knows: base URL, host, countries, the provider\'s statement about storage and the day it was checked, sources, models). Reads no document and calls no provider.',
      input: z.object({}),
      output: settingOutput.extend({
        onThisMachine: z.boolean(),
        textRecognition: z.boolean(),
        inboxWaiting: z.int(),
        externalConsent: consentOutput.nullable(),
        tokenConfigured: z.boolean(),
        tokenSetAt: z.string().nullable(),
        destinations: z.array(destinationOutput),
        /** Why the model lane is paused and since when (ISO time); null: it is not. After `provider_auth`, `model_unavailable` or `provider_budget` documents are read by the rules only until the setting is saved, a token is stored or a check passes. Kept in the server's memory: a restart lifts it. */
        paused: z.object({ code: z.enum(PAUSING_FAILURE_CODES), since: z.string() }).nullable(),
        /** What the runs of this calendar month (UTC) that named a provider host used, in tokens; null when there was none. Reading and assigning together; no price. */
        usageThisMonth: z.object({ runs: z.int(), prompt: z.int(), cached: z.int(), completion: z.int(), reasoning: z.int() }).nullable(),
      }),
      scope: 'receipts:read',
      risk: 'read',
      handler: async (_input, context) => {
        const record = await store(context).current();
        const waiting = await repository(context).listWaitingForModel(MODEL_READABLE_TYPES, 1);
        const token = await tokens(context)?.current();
        const monthStart = new Date(Date.UTC(context.now.getUTCFullYear(), context.now.getUTCMonth(), 1));
        const used = await repository(context).modelUsageSince(monthStart);
        return {
          ...shown(record),
          onThisMachine: onThisMachine(record?.url ?? null),
          textRecognition: (await extraction?.textRecognition?.()) ?? false,
          inboxWaiting: waiting.total,
          externalConsent: consentShown(record),
          tokenConfigured: token !== undefined,
          tokenSetAt: token?.setAt ?? null,
          paused: record?.state === 'openai_compatible' ? (extraction?.paused?.(context.organizationId) ?? null) : null,
          usageThisMonth: used.runs === 0 ? null : used,
          destinations: EXTRACTION_DESTINATIONS.map((destination) => ({ ...destination, countries: [...destination.countries], sources: [...destination.sources], models: destination.models.map((model) => ({ ...model })) })),
        };
      },
    }),
  );

  const probe = async (url: string): Promise<ProbeResult> => {
    if (extraction === undefined) throw new ReceiptError('no_provider', 'This server cannot read documents with a model.');
    return extraction.probe(url);
  };

  /** The check of the stored OpenAI-compatible setting (ADR-0063): the token is the stored one, never an input. */
  const checkProvider = async (stored: ExtractionSettingRecord, context: HandlerContext): Promise<z.output<typeof providerCheckOutput>> => {
    if (extraction?.checkProvider === undefined) throw new ReceiptError('no_provider', 'This server cannot check a provider.');
    const host = stored.url === null ? null : hostOf(stored.url);
    if (stored.url === null || stored.model === null || host === null) throw new ReceiptError('extraction_not_set_up', 'No address and model are stored yet.');
    const network = networkOfHost(host, stored.trustedNetwork);
    if (network === 'public' && stored.externalConsent?.host !== host) throw new ReceiptError('extraction_consent_needed', 'There is no consent for this host: a person gives it with extraction_consent.give.');
    const opened = await openedToken(context, options);
    const result = await extraction.checkProvider({
      organizationId: context.organizationId,
      url: stored.url,
      model: stored.model,
      reasoningEffort: stored.reasoningEffort,
      trustedNetwork: stored.trustedNetwork,
      token: opened === undefined || opened === 'unreadable' ? undefined : opened.token,
      preferredIds: EXTRACTION_DESTINATIONS.flatMap((destination) => destination.models.map((model) => model.id)),
    });
    // a token that is stored but does not open (another key) is "no token" for the person: they store it again
    const unreadable = opened === 'unreadable' && result.reason === 'no_token';
    return {
      provider: 'openai_compatible',
      status: result.status,
      reason: unreadable ? 'no_token' : result.reason,
      onThisMachine: result.network === 'loopback',
      models: result.models.map((name) => ({ name })),
      storedModelUsable: result.modelListed,
      steps: result.steps,
      usage: result.usage === null ? null : { ...result.usage },
    };
  };

  registry.register(
    defineCommand({
      name: 'extraction_settings.check',
      description:
        'Check the reading of this organization (owner only). Without url and with the state openai_compatible stored, the stored provider is checked in three steps, each ok, skipped or a code: models (the list at GET /models with the stored token; no_token, provider_auth, unreachable, timeout, provider_error), ' +
        'model (the stored model is in the list, else model_unavailable) and reading (one reading of a small invented page with the real prompt, the strict schema and the stored reasoning effort; the answer must be valid and contain the invented gross total: model_no_vision when it does not, ' +
        'schema_ignored when the answer is no JSON or not the schema, also provider_budget, rate_limited, request_too_large, timeout). The answer has provider openai_compatible, status ok or failed, reason (the first code, null when ok), models (the ids of the list, two ids of one model once), ' +
        'storedModelUsable, steps and usage (the tokens of the test reading). The token is the stored one and is never an input or an output. The check sends the invented page and no document, runs through the gate of calls to other servers (reason busy when no slot is free) ' +
        'and lifts the pause of the model lane when it passes. ' +
        'Otherwise (with url, or any other state) it asks the Ollama at an address which models it has that are local and can read images; without url the stored address is asked and storedModelUsable says whether the stored model is still among them. ' +
        'The Ollama answer is ok (onThisMachine, models) or failed with a reason: address_not_allowed, unreachable, timeout, provider_error, no_vision_model or busy (too many calls to other servers; try again). ' +
        'Changes nothing. The call waits for the answer for a few seconds (the provider check up to a minute). A check of Ollama sends no document: it only asks Ollama for its list of models.',
      input: z.object({ url: z.string().trim().min(1).max(500).optional() }),
      output: checkOutput,
      scope: 'extraction_settings:write',
      risk: 'read',
      handler: async (input, context): Promise<z.output<typeof checkOutput>> => {
        const stored = await store(context).current();
        if (input.url === undefined && stored?.state === 'openai_compatible') return checkProvider(stored, context);
        const storedUrl = stored?.state === 'ollama' ? stored.url : null;
        const wanted = input.url === undefined ? storedUrl : input.url;
        if (wanted === null) throw new ReceiptError('extraction_not_set_up', 'No address is stored yet: give url.');
        let url: string;
        try {
          url = normalizedUrl(wanted);
        } catch {
          return { status: 'failed', reason: 'address_not_allowed', onThisMachine: false, storedModelUsable: null };
        }
        const result = await probe(url);
        if (result.status === 'failed') return { status: 'failed', reason: result.reason, onThisMachine: result.onThisMachine, storedModelUsable: null };
        const storedModel = stored?.state === 'ollama' && storedUrl !== null && normalizedUrlOrNull(storedUrl) === url ? stored.model : null;
        return {
          status: 'ok',
          onThisMachine: result.onThisMachine,
          models: result.models.map((model) => ({ name: model.name })),
          storedModelUsable: storedModel === null ? null : result.models.some((model) => sameModel(model.name, storedModel)),
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'extraction_settings.set',
      description:
        'Set how this organization reads documents (owner only; an agent needs a person\'s approval, which names old and new state, address and model). state off: work without a model; nothing is read. ' +
        'state ollama: give url (http://host:port of an Ollama on this machine or in your own network), model (a tag that extraction_settings.check listed) and, for an address that is not this machine, trustedNetwork true: ' +
        'your statement that the machine is yours and the network trusted (the pages of a document travel there unencrypted and Ollama has no sign-in). The command runs the check itself and stores nothing ' +
        'unless the address is allowed, Ollama answers there and the model is installed, local and reads images. Refused with: extraction_address_not_allowed, extraction_unreachable, extraction_timeout, ' +
        'extraction_provider_error, extraction_no_vision_model, extraction_busy, extraction_model_unavailable (the model is not among the models that read images), extraction_trust_needed, invalid_input, no_provider. ' +
        'state openai_compatible: give url (the base URL of an OpenAI-compatible provider, for example https://inference.hetzner.com/v1), model and optionally reasoningEffort. A public host needs https and a consent that a person gave for exactly that host (extraction_consent.give; also an agent cannot move the reading to a public host without it): refused with extraction_consent_needed. ' +
        'A loopback or private-network address follows the rule of ollama (trustedNetwork true for an address that is not this machine; plain http is allowed there). The command makes no call to the provider; the token is never an input (a person stores it with extraction_token.set). ' +
        'A change drops the reads of this organization that still wait (their receipts stay in the inbox); the document being read is finished. Nothing is read by this command: see receipt.extract_inbox.',
      input: setInput,
      output: z.object({ previous: settingOutput, current: settingOutput }),
      scope: 'extraction_settings:write',
      // Where the documents of the organization are sent is decided here: a person releases a change by an agent.
      risk: 'irreversible',
      handler: async (input, context) => {
        const repo = store(context);
        const before = await repo.current();
        let next: { url: string | null; model: string | null; trustedNetwork: boolean; reasoningEffort: string | null };
        if (input.state === 'off') {
          if (input.url !== undefined || input.model !== undefined || input.trustedNetwork === true || input.reasoningEffort !== undefined) {
            throw new ReceiptError('invalid_input', 'The state off takes no address and no model.');
          }
          next = { url: null, model: null, trustedNetwork: false, reasoningEffort: null };
        } else if (input.state === 'openai_compatible') {
          next = openAiPlan(input, before);
        } else {
          if (input.reasoningEffort !== undefined) throw new ReceiptError('invalid_input', 'The state ollama takes no reasoningEffort.');
          if (input.url === undefined || input.model === undefined) throw new ReceiptError('invalid_input', 'The state ollama needs url and model.');
          const url = normalizedUrl(input.url);
          const result = await probe(url);
          if (result.status === 'failed') throw refusal(result.reason);
          const listed = result.models.find((model) => sameModel(model.name, input.model as string));
          if (listed === undefined) {
            throw new ReceiptError('extraction_model_unavailable', 'This model is not among the models of that Ollama that can read images. Run the check again and choose one of the listed.');
          }
          if (!result.onThisMachine && input.trustedNetwork !== true) {
            throw new ReceiptError('extraction_trust_needed', 'An address that is not this machine needs your statement that the machine is yours and the network trusted (trustedNetwork true).');
          }
          next = { url, model: listed.name, trustedNetwork: !result.onThisMachine, reasoningEffort: null };
        }
        const record = await repo.save({ state: input.state, ...next });
        // A save lifts the pause of the model lane, changed or not (ADR-0063 point 5); the memory of the server is no part of the transaction, so it is done after the commit.
        if (extraction?.liftPause !== undefined) {
          const organizationId = context.organizationId;
          context.tx.get(COMMIT_HOOKS).add(() => extraction.liftPause?.(organizationId));
        }
        const changed = before === undefined || before.state !== record.state || before.url !== record.url || before.model !== record.model || before.reasoningEffort !== record.reasoningEffort;
        if (changed && extraction !== undefined) {
          const organizationId = context.organizationId;
          context.tx.get(COMMIT_HOOKS).add(() => extraction.drop(organizationId));
        }
        return { previous: shown(before), current: shown(record) };
      },
      // What a person sees before releasing an agent's request: the old and the new setting. The check is not run here (no call to a provider before approval).
      preview: async (input, context) => {
        const before = await store(context).current();
        if (input.state === 'openai_compatible') openAiPlan(input, before);
        return {
          wouldChange: {
            from: shown(before),
            to:
              input.state === 'off'
                ? { state: 'off', url: null, model: null, trustedNetwork: false, reasoningEffort: null }
                : { state: input.state, url: input.url ?? null, model: input.model ?? null, trustedNetwork: input.trustedNetwork === true, reasoningEffort: input.reasoningEffort ?? null },
          },
        };
      },
    }),
  );

  const consentOf = (record: ExtractionSettingRecord | undefined): z.output<typeof consentOutput> => {
    const consent = consentShown(record);
    if (consent === null) throw new ReceiptError('extraction_not_set_up', 'No consent is stored.');
    return consent;
  };

  registry.register(
    defineCommand({
      name: 'extraction_consent.give',
      description:
        'Give the consent to send documents to one public host (people only, owner only; an agent cannot). Input: host (without scheme, port or path, for example inference.hetzner.com), agreementConcluded (must be true: the person says that the data processing agreement with the provider is concluded; MARIE cannot check it) ' +
        'and, for a host MARIE does not know, providerName, country and storageStatement (what the provider says about storing prompts and outputs). For a host that extraction_settings.get lists under destinations, MARIE\'s own provider name, countries and storage statement are stored and those inputs are ignored. ' +
        'Without a stored setting a setting with the state off is made to hold it. A consent is for one host: giving one replaces the one there is, and a setting that points at another host is then refused until it is set again. Stores the consent with the time and the person; the audit log holds the input. Refused with: invalid_input (agreementConcluded false, a host that is not a public host name, missing facts for an unknown host).',
      input: consentInput,
      output: consentOutput,
      scope: 'extraction_provider:write',
      risk: 'irreversible',
      actors: ['user'],
      handler: async (input, context) => {
        if (input.agreementConcluded !== true) throw new ReceiptError('invalid_input', 'The consent needs the statement that the data processing agreement is concluded (agreementConcluded true).');
        const host = input.host.toLowerCase();
        if (!HOSTNAME.test(host) || networkOfHost(host, false) !== 'public' || host.length > 253) {
          throw new ReceiptError('invalid_input', 'The host is the name of a public server without scheme, port or path (for example inference.hetzner.com).');
        }
        const known = destinationForHost(host);
        let facts: { providerName: string; country: string; storageStatement: string };
        if (known !== undefined) {
          facts = { providerName: known.providerName, country: known.countries.join(', '), storageStatement: known.storageStatement };
        } else {
          if (input.providerName === undefined || input.country === undefined || input.storageStatement === undefined) {
            throw new ReceiptError('invalid_input', 'For a host MARIE does not know, give providerName, country and storageStatement.');
          }
          facts = { providerName: input.providerName, country: input.country, storageStatement: input.storageStatement };
        }
        const record = await store(context).giveConsent({ ...facts, host, agreementConcluded: true });
        return consentOf(record);
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'extraction_consent.withdraw',
      description:
        'Withdraw the consent to send documents to a public host (people only, owner only). When the setting points at that host, the state becomes off in the same step and the reads that still wait are dropped (their receipts stay in the inbox). ' +
        'Takes nothing back that was read before. The token stays stored: remove it with extraction_token.clear. Output: state after the withdrawal and whether a consent was removed.',
      input: z.object({}),
      output: z.object({ withdrawn: z.boolean(), current: settingOutput }),
      scope: 'extraction_provider:write',
      risk: 'irreversible',
      actors: ['user'],
      handler: async (_input, context) => {
        const repo = store(context);
        const before = await repo.current();
        const record = await repo.withdrawConsent();
        const turnedOff = before !== undefined && record !== undefined && before.state !== record.state;
        if (turnedOff && extraction !== undefined) {
          const organizationId = context.organizationId;
          context.tx.get(COMMIT_HOOKS).add(() => extraction.drop(organizationId));
        }
        return { withdrawn: before?.externalConsent !== null && before?.externalConsent !== undefined, current: shown(record) };
      },
    }),
  );

  /** After a token was stored or removed: the reads that wait carry the old one and are dropped (their receipts stay in the inbox), and the pause of the model lane lifts. */
  const afterTokenChange = (context: HandlerContext): void => {
    if (extraction === undefined) return;
    const organizationId = context.organizationId;
    context.tx.get(COMMIT_HOOKS).add(() => {
      extraction.drop(organizationId);
      extraction.liftPause?.(organizationId);
    });
  };

  registry.register(
    defineCommand({
      name: 'extraction_token.set',
      description:
        'Store or replace the token of the organization\'s account at an OpenAI-compatible provider (people only, owner only; no agent ever carries it). The token is 1 to 512 printable characters; it is stored sealed and never returned, logged or named in an error. ' +
        'The command makes no call to the provider: extraction_settings.check does. Rotation is setting a new one. Output: tokenConfigured, tokenSetAt.',
      input: tokenInput,
      output: tokenOutput,
      scope: 'extraction_provider:write',
      risk: 'irreversible',
      actors: ['user'],
      // The token never reaches the audit log: it says only that one was given.
      auditInput: () => ({ token: '(not logged)' }),
      handler: async (input, context) => {
        const repo = tokens(context);
        if (repo === undefined || options.tokenSealer === undefined) throw new ReceiptError('extraction_token_unavailable', 'This server cannot store a provider token.');
        const record = await repo.save(options.tokenSealer.seal(input.token, context.organizationId));
        // The waiting requests hold the old token (in memory), a new one lifts the pause.
        afterTokenChange(context);
        return { tokenConfigured: true, tokenSetAt: record.setAt };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'extraction_token.clear',
      description: 'Remove the stored token of the provider (people only, owner only). The setting stays; a reading at a provider that needs a token fails until a new one is stored. It cannot be taken back: store the token again.',
      input: z.object({}),
      output: tokenOutput,
      scope: 'extraction_provider:write',
      risk: 'irreversible',
      actors: ['user'],
      handler: async (_input, context) => {
        await tokens(context)?.remove();
        afterTokenChange(context);
        return { tokenConfigured: false, tokenSetAt: null };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.extract_inbox',
      description:
        `Ask the organization's local model to read every receipt that waits in the inbox (a document a model can read and no run yet; at most ${EXTRACT_INBOX_LIMIT} per call). ` +
        'The command returns at once; the job reads them one after the other in the background (seconds to minutes each) and moves each to needs_review with a proposal, or stores a failed run. ' +
        'The text of the document (a text layer, or the text recognised from a photo or scan) is also read by the rules of MARIE and merged with what the model read (as receipt.extract says). '+
        'queued: how many were queued now; left: how many more wait beyond the limit of this call (call again). Receipts a job is reading already are not counted. Refused: no_provider (the organization has not turned a model on).',
      input: z.object({}),
      output: z.object({ queued: z.int(), left: z.int() }),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.reject',
      handler: async (_input, context) => {
        const reading = await readingSetting(context, options);
        if (extraction === undefined || reading === undefined) throw new ReceiptError('no_provider', await noProviderMessage(context, extraction));
        const userId = personOf(context);
        if (userId === undefined) throw new ReceiptError('invalid_input', 'The model reads as a person; this caller acts for none.');
        const waiting = await repository(context).listWaitingForModel(MODEL_READABLE_TYPES, EXTRACT_INBOX_LIMIT);
        // Once per command: the same identifiers go to every request (the job reads the text of a PDF by rules next to the model, ADR-0060 slice 3).
        const own = waiting.items.length > 0 ? await ownIdentityOf(context, options) : { vatIds: [], ibans: [], names: [] };
        let queued = 0;
        for (const item of waiting.items) {
          if (!extraction.reserve(context.organizationId, item.receiptId)) continue;
          queued += 1;
          const organizationId = context.organizationId;
          const request: ModelExtractionRequest = { kind: 'model', organizationId, receiptId: item.receiptId, fileId: item.fileId, storageKey: item.storageKey, mimeType: item.mimeType, userId, own, ...(item.furtherPages.length > 0 && { furtherPages: item.furtherPages }), ...(item.pageFrom !== null && item.pageTo !== null && { pageFrom: item.pageFrom, pageTo: item.pageTo }), ...reading };
          context.tx.get(COMMIT_HOOKS).add(
            () => extraction.start(request),
            () => extraction.release(organizationId, item.receiptId),
          );
        }
        return { queued, left: Math.max(0, waiting.total - waiting.items.length) };
      },
    }),
  );
}

function normalizedUrlOrNull(url: string): string | null {
  try {
    return normalizedUrl(url);
  } catch {
    return null;
  }
}
