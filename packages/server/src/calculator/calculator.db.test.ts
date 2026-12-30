/**
 * The calculator through its commands against PostgreSQL (ADR-0079 slice 2): setting and consent, a told project, the answer of a model, the changes of a person, the estimate
 * draft, and what a restart finds. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise. No test asks a real model.
 */
import { CommandExecutor, type Actor, type Channel, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { PgUnitOfWork, createOrganization, listOpenCalculationRuns } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import type { Answer, AnswerLine, AskResult } from '@marie/extraction/calculation';
import { startMockOllama, startMockOpenAi, VISION_MODEL, type MockOllama, type MockOpenAi } from '@marie/extraction/testing';
import { InMemoryFileStore } from '@marie/files';
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCommandRegistry } from '../commands.js';
import { ExtractionJob } from '../extraction-job.js';
import { SecretBox } from '../web/secret-box.js';
import { startWebServer } from '../web/server.js';
import { CalculatorJob, type Question } from './job.js';

type Out = Record<string, any>;
/** Stands in for the secret box: long enough for the table. */
const sealer = { seal: (token: string) => Buffer.from(`\u0001${token.padEnd(64)}`), open: (sealed: Uint8Array) => Buffer.from(sealed).toString().slice(1).trimEnd() };
const HOST = 'inference.hetzner.com';
const TEXT = 'Beim Kunden sechs Türen abschleifen und lackieren, drei Stunden abkleben. Den Lack kaufe ich um 100 Euro.';
const factor = (words: string, value: number, unit: 'none' | 'hour' = 'none') => ({ words, origin: 'told' as const, op: 'times' as const, value, unit, per: null });
const line = (name: string, over: Partial<AnswerLine>): AnswerLine => ({ name, item: null, unit: null, unitName: null, quantity: null, waste: null, way: null, price: null, ...over });

/** What a good model answers to TEXT, choosing from the items it was shown. */
const answerTo = ({ input }: Question): Answer => {
  const number = (name: string) => input.items?.find((item) => item.name === name)?.number ?? null;
  return {
    lines: [
      line(input.items === null ? 'Türen lackieren' : 'Türen schleifen und lackieren', { item: number('Tür lackieren'), unit: input.items === null ? 'piece' : null, quantity: [{ sign: 'plus', factors: [factor('sechs Türen', 6)] }] }),
      line('Abkleben', { item: number('Arbeitsstunde'), unit: input.items === null ? 'hour' : null, quantity: [{ sign: 'plus', factors: [factor('drei Stunden', 3, 'hour')] }] }),
      line('Lack', { unit: 'flat', price: { words: 'um 100 Euro', kind: 'purchase', per: 'line', amount: 100 } }),
    ],
    questions: [{ question: 'Wie viele Anstriche?', assumed: 'einer' }],
    total: null,
  };
};
const result = (answer: Answer | null): AskResult => ({ answer, attempts: 1, ms: 12, tokensIn: 100, tokensOut: 50, failure: null });

describe.skipIf(!databaseTestsEnabled)('the calculator', () => {
  let t: TestDatabase;
  let org: { id: string; user: string };
  let contactId: string;
  let executor: CommandExecutor;
  let lane: ExtractionJob;
  let job: CalculatorJob;
  let ask: ((question: Question) => Promise<AskResult>) | undefined;
  let asked: Question[];
  let log: string[];
  const mocks: (MockOllama | MockOpenAi)[] = [];
  let count = 0;

  const scopes = new Set(createCommandRegistry().registry.list().map((command) => command.scope));
  const now = new Date('2026-12-30T10:00:00Z');
  const context = (actor?: Actor, channel: Channel = 'api'): CommandContext => ({ actor: actor ?? { type: 'user', id: org.user, scopes }, channel, organizationId: org.id, now });
  const run = async (name: string, input: unknown = {}): Promise<Out> => {
    const done = await executor.execute(name, input, context());
    if (done.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(done)}`);
    return done.output as Out;
  };
  const refusal = async (name: string, input: unknown = {}, actor?: Actor): Promise<string> => {
    const done = await executor.execute(name, input, context(actor));
    return done.status === 'rejected' ? (done.code ?? done.reason) : done.status;
  };
  const newServer = () => {
    log = [];
    lane = new ExtractionJob({ log: (text) => log.push(text) });
    job = new CalculatorJob({ lane, log: (text) => log.push(text), clock: () => now, ask: (question) => { asked.push(question); return (ask ?? (async (own) => result(answerTo(own))))(question); } });
    const { registry } = createCommandRegistry({ extraction: lane, calculator: job, tokenSealer: sealer });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
    job.attach(executor);
  };
  const ollama = async () => {
    const mock = await startMockOllama({ ...VISION_MODEL });
    mocks.push(mock);
    await run('extraction_settings.set', { state: 'ollama', url: mock.url, model: 'vision-test:8b' });
    return mock;
  };
  /** A calculation that a local model has answered. */
  const calculated = async (): Promise<Out> => {
    await ollama();
    await run('calculation_settings.set', { state: 'on', model: 'vision-test:8b', surchargeBp: 2000, reserveBp: 1000, rules: ['Mindestens 2 Stunden.'] });
    const { calculation } = await run('calculation.create', { text: TEXT, title: 'Türen Huber' });
    await lane.idle();
    return (await run('calculation.get', { id: calculation.id }))['calculation'];
  };

  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });
  beforeEach(async () => {
    asked = [];
    ask = undefined;
    count += 1;
    const created = await createOrganization(t.db, { name: `Maler ${count}`, country: 'AT', baseCurrency: 'EUR', ownerEmail: `owner-${count}@example.test`, ownerName: 'Olga Owner' });
    org = { id: created.organizationId, user: created.ownerUserId };
    newServer();
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2025-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    contactId = (await run('contact.create', { kind: 'company', name: 'Huber GmbH', country: 'AT' }))['contact'].id;
    await run('item.create', { name: 'Tür lackieren', description: 'Beide Seiten, zwei Anstriche', unit: 'piece', unitPriceNet: 14_000 });
    await run('item.create', { name: 'Arbeitsstunde', unit: 'hour', unitPriceNet: 6000 });
  });
  afterEach(async () => {
    await lane.stop();
    for (const mock of mocks.splice(0)) await mock.close();
  });

  it('turns a told project into lines, a sum and an estimate draft', async () => {
    const calculation = await calculated();
    expect(calculation).toMatchObject({ title: 'Türen Huber', sum: 84_000 + 19_800 + 12_000, open: 0, questions: [{ question: 'Wie viele Anstriche?', answer: null }], run: { state: 'done', host: expect.stringMatching(/^127\.0\.0\.1:/u), itemsSent: 2, itemsTotal: 2, tokensIn: 100, tokensOut: 50 } });
    expect(calculation['run'].sent).toEqual(['item_names', 'item_descriptions', 'item_prices', 'rules', 'percentages']);
    expect(calculation['lines'].map((entry: Out) => [entry['name'], entry['item']?.name ?? null, entry['quantity'], entry['quantityInEstimate'], entry['amount'], entry['shareOfSum']])).toEqual([
      ['Türen schleifen und lackieren', 'Tür lackieren', '6', '6', 84_000, 73],
      ['Abkleben', 'Arbeitsstunde', '3', '3.3', 19_800, 17],
      ['Lack', null, '1', '1', 12_000, 10],
    ]);
    expect(calculation['lines'][0].derivation.parts[0].factors[0]).toMatchObject({ words: 'sechs Türen', origin: 'told', value: 6, doubt: null, counted: true });

    const made = await run('calculation.to_estimate', { id: calculation['id'], expectedVersion: calculation['version'], contactId, form: 'lines' });
    const { document } = await run('estimate.get', { id: made['estimateId'] });
    expect(document).toMatchObject({ status: 'draft', title: 'Türen Huber', priceMode: 'net' });
    expect(document.totals).toMatchObject({ net: 115_800 });
    expect(document.lines.map((entry: Out) => [entry['name'], entry['quantity'], entry['unit'], entry['unitPrice']])).toEqual([['Türen schleifen und lackieren', '6', 'piece', 14_000], ['Abkleben', '3.3', 'hour', 6000], ['Lack', '1', 'flat', 12_000]]);
    expect(document.lines[0].description.blocks[0].runs[0].text).toBe('Beide Seiten, zwei Anstriche');
    // the customer sees neither what was paid nor that there is a surcharge or a reserve
    expect(JSON.stringify(document)).not.toMatch(/10000|surcharge|reserve|Aufschlag/iu);

    const after = (await run('calculation.get', { id: calculation['id'] }))['calculation'];
    expect(after.estimate).toEqual({ id: made['estimateId'], number: null, status: 'draft' });
    const again = { id: calculation['id'], expectedVersion: after.version, contactId, form: 'fixed' };
    expect(await refusal('calculation.to_estimate', again)).toBe('estimate_exists');
    await run('estimate.draft.discard', { id: made['estimateId'] });
    expect((await run('calculation.get', { id: calculation['id'] }))['calculation'].estimate).toBeNull();
  });

  it('makes a fixed price that lists the services without prices and hours, one line for each income account', async () => {
    const calculation = await calculated();
    const fixed = async (expectedVersion: number, another = false) => {
      const made = await run('calculation.to_estimate', { id: calculation['id'], expectedVersion, contactId, form: 'fixed', another });
      return { made, document: (await run('estimate.get', { id: made['estimateId'] }))['document'] };
    };
    const { made, document } = await fixed(calculation['version']);
    expect(made).toMatchObject({ flatLines: 1, sum: 115_800 });
    expect(document.lines).toHaveLength(1);
    expect(document.lines[0]).toMatchObject({ name: 'Türen Huber', quantity: '1', unit: 'flat', unitPrice: 115_800 });
    expect(document.lines[0].description).toEqual({ blocks: [{ type: 'bulletList', items: ['Türen schleifen und lackieren', 'Abkleben', 'Lack'].map((text) => ({ runs: [{ text }] })) }] });

    // An item with an income account of its own cannot share the line.
    const accounts = (await run('account.list'))['accounts'] as Out[];
    const usual = document.lines[0].accountId;
    const other = accounts.find((account) => account['kind'] === 'income' && account['id'] !== usual && account['systemRole'] == null)?.['id'];
    const item = calculation['lines'][1].item.id;
    await run('item.update', { id: item, expectedVersion: 1, name: 'Arbeitsstunde', unit: 'hour', unitPriceNet: 6000, accountId: other });
    const second = await fixed(calculation['version'] + 1, true);
    expect(second.made).toMatchObject({ flatLines: 2, sum: 115_800 });
    expect(second.document.lines.map((entry: Out) => entry['unitPrice']).sort()).toEqual([19_800, 96_000].sort());
    expect(second.document.totals.net).toBe(115_800);
  });

  it('makes no draft while a line misses something, and takes what the person fills in', async () => {
    ask = async () => result({ lines: [line('Beschläge tauschen', {})], questions: [], total: null });
    const calculation = await calculated();
    expect(calculation).toMatchObject({ open: 1, sum: 0 });
    const draft = (version: number) => ({ id: calculation['id'], expectedVersion: version, contactId, form: 'lines' });
    expect(await refusal('calculation.to_estimate', draft(calculation['version']))).toBe('calculation_open');
    const filled = (await run('calculation.update', { id: calculation['id'], expectedVersion: calculation['version'], lines: [{ id: calculation['lines'][0].id, unit: 'piece', quantity: '6' }] }))['calculation'];
    expect(filled.open).toBe(1);
    const priced = (await run('calculation.update', { id: calculation['id'], expectedVersion: filled.version, lines: [{ id: calculation['lines'][0].id, purchasePrice: 1000 }] }))['calculation'];
    expect(priced).toMatchObject({ open: 0, sum: 7200, lines: [{ priceFrom: 'bought', unitPrice: 1200, changed: true }] });
    expect(await refusal('calculation.update', { id: calculation['id'], expectedVersion: filled.version, title: 'alt' })).toBe('calculation_changed');
    expect(await refusal('calculation.to_estimate', draft(filled.version))).toBe('calculation_changed');
    await run('calculation.to_estimate', draft(priced.version));
  });

  it('works by hand without a model', async () => {
    const { calculation, notAsked } = await run('calculation.create', { text: TEXT });
    expect(notAsked).toBe('calculator_off');
    expect(calculation).toMatchObject({ run: null, lines: [], sum: 0 });
    const items = (await run('item.list', {}))['items'] as Out[];
    const { calculation: filled } = await run('calculation.update', { id: calculation.id, expectedVersion: 1, lines: [{ name: 'Türen', itemId: items.find((item) => item['name'] === 'Tür lackieren')?.['id'], quantity: '6' }] });
    expect(filled).toMatchObject({ sum: 84_000, open: 0, lines: [{ unit: 'piece', priceFrom: 'item' }] });
    expect(await refusal('calculation.run', { id: calculation.id })).toBe('calculator_off');
  });

  it('sends the answers along, believes a number that stands in one, and keeps what the person changed', async () => {
    const calculation = await calculated();
    const [doors, taping, paint] = calculation['lines'] as [Out, Out, Out];
    const changed = (await run('calculation.update', { id: calculation['id'], expectedVersion: calculation['version'], lines: [{ id: doors['id'], unitPrice: 15_000 }, { id: taping['id'] }] }))['calculation'];
    ask = async (question) => {
      const answer = answerTo(question);
      return result({ ...answer, lines: [...answer.lines, line('Zweiter Anstrich', { item: '1', quantity: [{ sign: 'plus', factors: [factor('elf Stück', 11)] }] })] });
    };
    await run('calculation.answer', { id: calculation['id'], answers: [{ questionId: changed.questions[0].id, answer: 'elf Stück' }] });
    await lane.idle();
    expect(asked.at(-1)?.input.answers).toEqual([{ question: 'Wie viele Anstriche?', answer: 'elf Stück' }]);
    const after = (await run('calculation.get', { id: calculation['id'] }))['calculation'];
    expect(after.lines.map((entry: Out) => [entry['name'], entry['unitPrice'], entry['changed']])).toEqual([['Türen schleifen und lackieren', 15_000, true], ['Abkleben', 6000, false], ['Zweiter Anstrich', 6000, false]]);
    expect(after.lines[2].derivation.parts[0].factors[0]).toMatchObject({ origin: 'told', doubt: null });
    expect(after.leftOut).toEqual(['Türen schleifen und lackieren', paint['name']]);
    expect(await refusal('calculation.answer', { id: calculation['id'], answers: [{ questionId: calculation['id'], answer: 'x' }] })).toBe('question_not_found');
  });

  it('sends only the kinds that are ticked when the question is asked, not when it was ordered', async () => {
    await ollama();
    await run('calculation_settings.set', { state: 'on', model: 'vision-test:8b', surchargeBp: 2000, rules: ['Mindestens 2 Stunden.'] });
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    ask = async (question) => { await held; return result(answerTo(question)); };
    const first = (await run('calculation.create', { text: TEXT }))['calculation'];
    const second = (await run('calculation.create', { text: TEXT }))['calculation'];
    while (asked.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await refusal('calculation.run', { id: first.id })).toBe('calculation_busy');
    expect(await refusal('calculation.update', { id: first.id, expectedVersion: 1, text: 'anders' })).toBe('calculation_busy');
    await run('calculation_settings.set', { send: ['rules'] });
    release();
    await lane.idle();
    expect(asked[0]?.input).toMatchObject({ itemPrices: true, itemDescriptions: true, percentages: { surchargeBp: 2000, reserveBp: 0 }, rules: ['Mindestens 2 Stunden.'] });
    expect(asked[1]?.input).toMatchObject({ items: null, itemPrices: false, itemDescriptions: false, rules: ['Mindestens 2 Stunden.'] });
    expect(asked[1]?.input.percentages).toBeUndefined();
    const { calculation } = await run('calculation.get', { id: second.id });
    expect(calculation.run).toMatchObject({ sent: ['rules'], itemsSent: 0, itemsTotal: 2 });
    expect(calculation.lines[0]).toMatchObject({ item: null, proposedItem: { name: 'Tür lackieren' }, unitPrice: null });
  });

  it('asks a public host only with a consent of its own, for the kinds it names', async () => {
    const receipts = { host: HOST, agreementConcluded: true };
    await run('extraction_consent.give', receipts);
    await run('extraction_settings.set', { state: 'openai_compatible', url: `https://${HOST}/v1`, model: 'zai-org/GLM-5.3-Flash' });
    await run('extraction_token.set', { token: 'secret-token' });
    const on = { state: 'on', model: 'zai-org/GLM-5.3' };
    expect(await refusal('calculation_settings.set', on)).toBe('calculation_consent_needed');
    const consent = await run('calculation_consent.give', { ...receipts, send: ['rules', 'item_names'] });
    expect(consent).toMatchObject({ providerName: 'Hetzner Online GmbH', send: ['item_names', 'rules'], givenBy: org.user });
    expect(await refusal('calculation_settings.set', { ...on, send: ['item_names', 'item_prices'] })).toBe('calculation_consent_needed');
    expect((await run('calculation_settings.set', on))['current']).toMatchObject({ state: 'on', send: ['item_names', 'rules'] });

    // taken away, a kind comes back only with a new consent, also for a person
    await run('calculation_settings.set', { send: ['rules'] });
    expect(await refusal('calculation_settings.set', { send: ['item_names', 'rules'] })).toBe('calculation_consent_needed');
    const { calculation } = await run('calculation.create', { text: TEXT });
    await lane.idle();
    expect(asked[0]).toMatchObject({ token: 'secret-token', place: { host: HOST, model: 'zai-org/GLM-5.3', send: ['rules'] }, input: { items: null } });
    expect((await run('calculation.get', { id: calculation.id }))['calculation'].run).toMatchObject({ host: HOST, sent: ['rules'], state: 'done' });

    // without the consent for receipts reading is off, and the calculator goes on
    await run('extraction_consent.withdraw');
    expect(await run('extraction_settings.get')).toMatchObject({ state: 'off' });
    expect(await run('calculation_settings.get')).toMatchObject({ state: 'on', notAsked: null, publicHost: true, usageThisMonth: { runs: 1, tokensIn: 100, tokensOut: 50 } });
    // and the other way round
    await run('extraction_consent.give', receipts);
    expect((await run('calculation_consent.withdraw'))['current']).toMatchObject({ state: 'off', send: [], rules: [] });
    expect(await run('extraction_settings.get')).toMatchObject({ externalConsent: { host: HOST } });
    expect(await refusal('calculation.run', { id: calculation.id })).toBe('calculator_off');
  });

  it('stops when reading moves to another provider, and sends nothing there', async () => {
    await calculated();
    await run('extraction_consent.give', { host: HOST, agreementConcluded: true });
    await run('extraction_settings.set', { state: 'openai_compatible', url: `https://${HOST}/v1`, model: 'zai-org/GLM-5.3-Flash' });
    const before = asked.length;
    expect((await run('calculation.create', { text: TEXT }))['notAsked']).toBe('calculator_provider_changed');
    // a change of the surcharge alone does not move the calculator along
    await run('calculation_settings.set', { surchargeBp: 1500 });
    expect((await run('calculation_settings.get'))['notAsked']).toBe('calculator_provider_changed');
    await lane.idle();
    expect(asked).toHaveLength(before);
  });

  it('lets an agent change the setting only with a person, and never give a consent', async () => {
    const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: org.user, grantId: 'g1', scopes };
    expect(await refusal('calculation_consent.give', { host: HOST, agreementConcluded: true, send: [] }, agent)).toBe('forbidden');
    expect(await refusal('calculation_settings.set', { reserveBp: 500 }, agent)).toBe('confirmation_required');
    expect((await executor.execute('calculation.begin_run', { runId: org.id }, context())).status).toBe('rejected');
  });

  it('keeps the text and says why when the model fails, and asks again after a restart', async () => {
    ask = async () => { throw Object.assign(new Error('secret of the provider'), { name: 'OllamaTimeout' }); };
    const calculation = await calculated();
    expect(calculation).toMatchObject({ text: TEXT, lines: [], run: { state: 'failed', failure: 'timeout' } });
    expect(log.join()).not.toMatch(/secret|Türen/u);

    // The server stops while the model works: the question stays and is asked by the next one.
    ask = () => new Promise(() => {});
    await run('calculation.run', { id: calculation['id'] });
    while (asked.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
    await lane.stop(10);
    const open = async () => (await listOpenCalculationRuns(t.db)).filter((entry) => entry.organizationId === org.id);
    expect(await open()).toHaveLength(1);
    ask = undefined;
    newServer();
    job.resume(await open());
    await lane.idle();
    expect(await open()).toEqual([]);
    expect((await run('calculation.get', { id: calculation['id'] }))['calculation']).toMatchObject({ open: 0, run: { state: 'done' } });

    // One that ended the server twice is not begun a third time.
    ask = () => new Promise(() => {});
    await run('calculation.run', { id: calculation['id'] });
    for (const starts of [1, 2, 3]) {
      if (starts > 1) job.resume(await open());
      if (starts < 3) while (asked.length < 3 + starts) await new Promise((resolve) => setTimeout(resolve, 5));
      else await lane.idle();
      await lane.stop(10);
      if (starts < 3) newServer();
    }
    expect((await run('calculation.get', { id: calculation['id'] }))['calculation'].run).toMatchObject({ state: 'failed', failure: 'interrupted' });
  });

  it('is part of the server, which asks at its start what waited', async () => {
    await ollama();
    await run('calculation_settings.set', { state: 'on', model: 'vision-test:8b' });
    await lane.stop();
    const { calculation } = await run('calculation.create', { text: TEXT });
    expect(calculation.run.state).toBe('waiting');
    const server = await startWebServer({ secrets: new SecretBox(randomBytes(32)), db: t.db, fileStore: new InMemoryFileStore(), port: 0, clock: () => now, calculatorAsk: async (question) => result(answerTo(question)), log: () => undefined });
    try {
      const state = async () => (await run('calculation.get', { id: calculation.id }))['calculation'].run.state;
      await expect.poll(state).toBe('done');
    } finally {
      await server.stop();
    }
  });

  it('asks before receipts that wait', async () => {
    const order: string[] = [];
    let release = () => {};
    lane.runFirst(() => new Promise((resolve) => { release = resolve; }));
    lane.reserve(org.id, 'r1');
    lane.start({ kind: 'model', provider: 'ollama', organizationId: org.id, receiptId: 'r1', get storageKey() { order.push('receipt'); return 'x'; } } as never);
    lane.runFirst(async () => { order.push('calculator'); });
    release();
    await lane.idle();
    expect(order[0]).toBe('calculator');
  });

  it('writes no text, name or price into the audit log, and leaves only the count after a deletion', async () => {
    const calculation = await calculated();
    await run('calculation.answer', { id: calculation['id'], answers: [{ questionId: calculation['questions'][0].id, answer: 'Geheime Antwort' }], ask: false });
    await run('calculation.update', { id: calculation['id'], expectedVersion: calculation['version'] + 1, title: 'Geheimer Titel', lines: [{ name: 'Geheime Leistung', unit: 'flat', quantity: '1', unitPrice: 987_654 }] });
    await run('calculation.delete', { id: calculation['id'] });
    const logged = JSON.stringify((await t.admin.query(`SELECT entry FROM audit_event WHERE organization_id = $1 AND command LIKE 'calculation%'`, [org.id])).rows);
    expect(logged).toContain('calculation.end_run');
    expect(logged).not.toMatch(/Türen|abkleben|Geheime|987654|Mindestens/u);
    expect(await refusal('calculation.get', { id: calculation['id'] })).toBe('not_found');
    expect(await run('calculation_settings.get')).toMatchObject({ usageThisMonth: { runs: 1, tokensIn: 100 } });
  });

  it('shows an organization only its own calculations', async () => {
    const calculation = await calculated();
    const created = await createOrganization(t.db, { name: 'Andere', country: 'AT', baseCurrency: 'EUR', ownerEmail: `other-${count}@example.test`, ownerName: 'Otto Other' });
    const mine = org;
    org = { id: created.organizationId, user: created.ownerUserId };
    expect(await refusal('calculation.get', { id: calculation['id'] })).toBe('not_found');
    expect(await run('calculation.list')).toEqual({ calculations: [], nextAfterId: null });
    org = mine;
    await run('calculation.create', { text: '100 % sicher', ask: false });
    expect((await run('calculation.list', { limit: 1 }))).toMatchObject({ calculations: [{ excerpt: '100 % sicher', runState: null }], nextAfterId: expect.any(String) });
    expect((await run('calculation.list', { search: '0 % s' }))['calculations']).toHaveLength(1);
    expect((await run('calculation.list', { search: 'türen h' }))['calculations']).toMatchObject([{ title: 'Türen Huber', runState: 'done', open: 0 }]);
  });

  it('asks the real clients: the local model after a look whether it is local, the provider with token and effort', async () => {
    const answer = JSON.stringify(answerTo({ input: { items: [{ name: 'Tür lackieren', number: '2' }, { name: 'Arbeitsstunde', number: '1' }] } } as unknown as Question));
    const provider = await startMockOpenAi({ models: ['big-model'], chat: { content: answer } });
    mocks.push(provider);
    const real = new CalculatorJob({ lane, clock: () => now });
    const { registry } = createCommandRegistry({ extraction: lane, calculator: real, tokenSealer: sealer });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
    real.attach(executor);
    await run('extraction_settings.set', { state: 'openai_compatible', url: provider.url, model: 'big-model' });
    await run('extraction_token.set', { token: 'secret-token' });
    expect(await run('calculation_settings.check')).toEqual({ status: 'ok', provider: 'openai_compatible', host: '127.0.0.1', models: [{ name: 'big-model', measured: 'not_measured' }] });
    await run('calculation_settings.set', { state: 'on', model: 'big-model', reasoningEffort: 'high' });
    const { calculation } = await run('calculation.create', { text: TEXT });
    await lane.idle();
    expect((await run('calculation.get', { id: calculation.id }))['calculation']).toMatchObject({ open: 0, sum: 84_000 + 18_000 + 10_000, run: { state: 'done', tokensIn: 10, tokensOut: 20 } });
    const chat = provider.requests.find((request) => request.method === 'POST');
    expect(chat?.headers.authorization).toBe('Bearer secret-token');
    expect(chat?.body).toMatchObject({ model: 'big-model', reasoning_effort: 'high' });

    const local = await ollama();
    expect(await run('calculation_settings.check')).toMatchObject({ status: 'ok', provider: 'ollama', models: [{ name: 'vision-test:8b' }] });
    expect(await refusal('calculation_settings.set', { state: 'on', model: 'unknown' })).toBe('calculator_model_unavailable');
    await run('calculation_settings.set', { state: 'on', model: 'vision-test:8b' });
    await run('calculation.run', { id: calculation.id });
    await lane.idle();
    expect(local.requests.map((request) => request.path).slice(-4)).toEqual(['/api/tags', '/api/show', '/api/chat', '/api/chat']);
    // the mock answers with a receipt, twice: no calculation, and the lines of before stay
    expect((await run('calculation.get', { id: calculation.id }))['calculation']).toMatchObject({ open: 0, run: { state: 'failed', failure: 'invalid_output' } });
  });
});
