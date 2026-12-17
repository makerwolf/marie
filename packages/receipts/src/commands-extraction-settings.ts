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
import { MODEL_READABLE_TYPES, ownIdentityOf, personOf, readingSetting, repository, type ModelExtractionRequest, type ReceiptCommandOptions } from './commands-shared.js';
import { EXTRACTION_SETTING_STORE, PROBE_FAILURES, viewOf, withDefaultTag, type ExtractionSettingRecord, type ProbeResult } from './extraction-setting.js';
import { ReceiptError, type ReceiptErrorCode } from './repository.js';

/** Most receipts `receipt.extract_inbox` queues in one call. */
export const EXTRACT_INBOX_LIMIT = 200;

const settingOutput = z.object({
  /** `undecided`: nothing was chosen yet (no stored setting). */
  state: z.enum(['undecided', 'off', 'ollama']),
  url: z.string().nullable(),
  model: z.string().nullable(),
  trustedNetwork: z.boolean(),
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
});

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

const sameModel = (listed: string, wanted: string): boolean => listed === wanted || listed === withDefaultTag(wanted);

const setInput = z.object({
  state: z.enum(['off', 'ollama']),
  /** For `ollama`: the address of Ollama, http://host:port (this machine, or a machine of your own network). */
  url: z.string().trim().min(1).max(500).optional(),
  /** For `ollama`: the tag of a model that the check of `extraction_settings.check` listed. */
  model: z.string().trim().min(1).max(300).optional(),
  /** For `ollama` at an address that is not this machine: true says that the machine is yours and the network trusted (documents travel there unencrypted, Ollama has no sign-in). */
  trustedNetwork: z.boolean().optional(),
});

export function registerExtractionSettingsCommands(registry: CommandRegistry, extraction: ReceiptCommandOptions['extraction'], options: ReceiptCommandOptions = {}): void {
  const store = (context: HandlerContext) => context.tx.get(EXTRACTION_SETTING_STORE);

  registry.register(
    defineCommand({
      name: 'extraction_settings.get',
      description:
        'Read how this organization reads documents with a model: state (undecided: nothing chosen yet; off: chosen to work without; ollama: an address and the tag of a vision model), url, model, ' +
        'onThisMachine (a loopback address: documents do not leave this machine), trustedNetwork (the statement that a machine of the own network is trusted), textRecognition (whether the server recognises the text of scans and photos itself: the rules read it and the values of the model are checked against it; without a model, photos and scans are read by the rules only when it is true) and inboxWaiting ' +
        '(receipts in the inbox with a document a model can read and no run yet: what receipt.extract_inbox would read). Reads no document and calls no provider.',
      input: z.object({}),
      output: settingOutput.extend({ onThisMachine: z.boolean(), textRecognition: z.boolean(), inboxWaiting: z.int() }),
      scope: 'receipts:read',
      risk: 'read',
      handler: async (_input, context) => {
        const record = await store(context).current();
        const waiting = await repository(context).listWaitingForModel(MODEL_READABLE_TYPES, 1);
        return { ...shown(record), onThisMachine: onThisMachine(record?.url ?? null), textRecognition: (await extraction?.textRecognition?.()) ?? false, inboxWaiting: waiting.total };
      },
    }),
  );

  const probe = async (url: string): Promise<ProbeResult> => {
    if (extraction === undefined) throw new ReceiptError('no_provider', 'This server cannot read documents with a model.');
    return extraction.probe(url);
  };

  registry.register(
    defineCommand({
      name: 'extraction_settings.check',
      description:
        'Ask the Ollama at an address which models it has that are local and can read images (owner only). Without url the stored address is asked and storedModelUsable says whether the stored model is still among them. ' +
        'Changes nothing. The answer is ok (onThisMachine, models) or failed with a reason: address_not_allowed, unreachable, timeout, provider_error, no_vision_model or busy (too many calls to other servers; try again). ' +
        'The call waits for the answer for a few seconds at most. It sends no document: it only asks Ollama for its list of models.',
      input: z.object({ url: z.string().trim().min(1).max(500).optional() }),
      output: probeOutput,
      scope: 'extraction_settings:write',
      risk: 'read',
      handler: async (input, context): Promise<z.output<typeof probeOutput>> => {
        const stored = await store(context).current();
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
        'A change drops the reads of this organization that still wait (their receipts stay in the inbox); the document being read is finished. Nothing is read by this command: see receipt.extract_inbox.',
      input: setInput,
      output: z.object({ previous: settingOutput, current: settingOutput }),
      scope: 'extraction_settings:write',
      // Where the documents of the organization are sent is decided here: a person releases a change by an agent.
      risk: 'irreversible',
      handler: async (input, context) => {
        const repo = store(context);
        const before = await repo.current();
        let next: { url: string | null; model: string | null; trustedNetwork: boolean };
        if (input.state === 'off') {
          if (input.url !== undefined || input.model !== undefined || input.trustedNetwork === true) {
            throw new ReceiptError('invalid_input', 'The state off takes no address and no model.');
          }
          next = { url: null, model: null, trustedNetwork: false };
        } else {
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
          next = { url, model: listed.name, trustedNetwork: !result.onThisMachine };
        }
        const record = await repo.save({ state: input.state, ...next });
        const changed = before === undefined || before.state !== record.state || before.url !== record.url || before.model !== record.model;
        if (changed && extraction !== undefined) {
          const organizationId = context.organizationId;
          context.tx.get(COMMIT_HOOKS).add(() => extraction.drop(organizationId));
        }
        return { previous: shown(before), current: shown(record) };
      },
      // What a person sees before releasing an agent's request: the old and the new setting. The check is not run here (no call to a provider before approval).
      preview: async (input, context) => {
        const before = await store(context).current();
        return {
          wouldChange: {
            from: shown(before),
            to: input.state === 'off' ? { state: 'off', url: null, model: null, trustedNetwork: false } : { state: 'ollama', url: input.url ?? null, model: input.model ?? null, trustedNetwork: input.trustedNetwork === true },
          },
        };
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
        const reading = await readingSetting(context, extraction);
        if (extraction === undefined || reading === undefined) throw new ReceiptError('no_provider', 'Reading documents with a model is not turned on for this organization (extraction_settings.get says its state).');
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
          const request: ModelExtractionRequest = { kind: 'model', organizationId, receiptId: item.receiptId, fileId: item.fileId, storageKey: item.storageKey, mimeType: item.mimeType, userId, own, ...reading };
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
