/**
 * Reopening issued invoices under a policy (ADR-0019), over in-memory stores with the Austrian module and the real
 * renderer. The database rules and the HTTP and MCP paths are in invoice-reopen.db.test.ts.
 */
import { decodeBase64, sha256Hex } from '@marie/files';
import { beforeEach, describe, expect, it } from 'vitest';
import { ORG, PROFILE, agent, context, refused, run, setup, user, type Env } from './invoicing-setup.js';

describe('reopening issued invoices (in memory)', () => {
  let env: Env;
  let contactId: string;

  async function prepare() {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: (await import('@marie/country-at')).austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: (await import('@marie/country-at')).austria.chart.systemAccounts('AT:standard') });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    contactId = ((await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'] as { id: string }).id;
  }
  const draft = (extra: Record<string, unknown> = {}) =>
    run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }], ...extra });
  const issued = async () => run(env, 'invoice.issue', { id: (await draft())['id'] });
  const get = async (id: string) => run(env, 'invoice.get', { id });
  /** A view inside the application: the web app's viewer. It does not take the file out of MARIE. */
  const view = (fileId: string) => env.accessLog.record({ kind: 'view', actorType: 'user', actorId: 'u1', channel: 'ui', fileId, documentId: 'x' });

  beforeEach(prepare);

  it('has the default policy until_released, records changes with old and new value, and an agent needs a human to change it', async () => {
    expect(await run(env, 'invoice_policy.get', {})).toMatchObject({ policy: 'until_released', isDefault: true, history: [] });
    const changed = await run(env, 'invoice_policy.set', { policy: 'with_warning' });
    expect(changed).toMatchObject({ policy: 'with_warning', previousPolicy: 'until_released', changedBy: { type: 'user' } });
    expect(await run(env, 'invoice_policy.get', {})).toMatchObject({ policy: 'with_warning', isDefault: false });
    expect(await refused(env, 'invoice_policy.set', { policy: 'with_warning' })).toMatchObject({ code: 'policy_unchanged' });
    const held = await env.executor.execute('invoice_policy.set', { policy: 'strict' }, context(agent, 'mcp'));
    expect(held).toMatchObject({ status: 'confirmation_required', preview: { wouldChangePolicy: { from: 'with_warning', to: 'strict' } } });
    expect((await run(env, 'invoice_policy.get', {}))['policy']).toBe('with_warning');
  });

  it('typo fixed in place: view, reopen, edit, issue again under the same number as revision 2 without a note', async () => {
    const first = await issued();
    await view(first['pdfFileId']);
    const before = await get(first['id']);
    expect(before).toMatchObject({ policy: 'until_released', reopen: { allowed: true, reasonCode: 'ok', requiresReason: false, warning: null } });
    expect(before['revisions']).toHaveLength(1);
    expect(before['revisions'][0]).toMatchObject({ revision: 1, isCurrent: true, leftMarie: { left: false, at: null, kind: null } });

    const reopened = await run(env, 'invoice.reopen', { id: first['id'], reason: 'Tippfehler' });
    expect(reopened['document']).toMatchObject({ status: 'issued', reopened: true, number: first['number'], revision: 1, issueDate: '2026-05-10' });
    expect(reopened['episode']).toMatchObject({ revision: 1, reason: 'Tippfehler', policy: 'until_released', state: 'open', leftMarie: { left: false } });
    expect((await get(first['id']))['reopen']).toMatchObject({ allowed: false, reasonCode: 'already_reopened' });

    // the draft commands work on it; the number is consumed
    const edited = await run(env, 'invoice.draft.update', { id: first['id'], lines: [{ description: 'Fotoshooting (Studio)', unitPrice: 1100_00 }] });
    expect(edited).toMatchObject({ status: 'issued', reopened: true, number: first['number'], totals: { gross: 1320_00 } });
    expect(await run(env, 'invoice.validate', { id: first['id'] })).toMatchObject({ canIssue: true, numberToBe: first['number'] });
    expect(Buffer.from(decodeBase64((await run(env, 'invoice.preview', { id: first['id'] }))['contentBase64'], 10_000_000)).toString('latin1').startsWith('%PDF-1.7')).toBe(true);
    expect(await refused(env, 'invoice.draft.discard', { id: first['id'] })).toMatchObject({ code: 'number_consumed' });
    expect(await refused(env, 'invoice.cancel', { id: first['id'] })).toMatchObject({ code: 'wrong_status' });
    expect(await refused(env, 'invoice.record_payment', { id: first['id'], paymentDate: '2026-06-01', amount: 100, account: 'bank' })).toMatchObject({ code: 'wrong_status' });

    const second = await run(env, 'invoice.issue', { id: first['id'] }, user, '2026-05-21T10:00:00Z');
    expect(second).toMatchObject({ status: 'issued', number: first['number'], revision: 2, totals: { gross: 1320_00 } });
    expect(second['legalNotes']).toEqual([]);
    expect(second['contentHash']).not.toBe(first['contentHash']);
    const after = await get(first['id']);
    expect(after['revisions'].map((r: any) => [r.revision, r.isCurrent, r.supersededByRevision, r.reason, r.policy])).toEqual([
      [1, false, 2, 'Tippfehler', 'until_released'],
      [2, true, null, null, null],
    ]);
    expect(after['reopenEpisode']).toBeNull();
    // both PDFs stay retrievable; the new sequence number was not touched
    for (const revision of [1, 2]) {
      const file = await run(env, 'invoice.get_file', { id: first['id'], revision });
      expect(sha256Hex(decodeBase64(file['contentBase64'], 10_000_000))).toBe(after['revisions'][revision - 1].contentHash);
    }
    expect((await run(env, 'invoice.issue', { id: (await draft())['id'] }))['number']).toBe('2026-0002');
  });

  it('an invoice that was downloaded cannot be reopened under until_released, and the access log says why', async () => {
    const first = await issued();
    await run(env, 'invoice.get_file', { id: first['id'] });
    const state = await get(first['id']);
    expect(state['revisions'][0]['leftMarie']).toMatchObject({ left: true, kind: 'download' });
    expect(state['reopen']).toMatchObject({ allowed: false, reasonCode: 'left_marie' });
    expect(await refused(env, 'invoice.reopen', { id: first['id'], reason: 'x' })).toMatchObject({ code: 'left_marie' });
  });

  it('strict refuses always; with_warning wants a reason once it left, and the new revision says it replaces the earlier version', async () => {
    const first = await issued();
    await run(env, 'invoice_policy.set', { policy: 'strict' });
    expect(await refused(env, 'invoice.reopen', { id: first['id'] })).toMatchObject({ code: 'policy_strict' });
    await run(env, 'invoice_policy.set', { policy: 'with_warning' });
    // not left yet: no reason needed, no warning
    expect((await get(first['id']))['reopen']).toMatchObject({ allowed: true, requiresReason: false, warning: null });

    await run(env, 'invoice.get_file', { id: first['id'] });
    const info = (await get(first['id']))['reopen'];
    expect(info).toMatchObject({ allowed: true, requiresReason: true });
    expect(info['warning']['de-AT']).toContain('verlassen');
    expect(info['warning']['en']).toContain('left MARIE');
    expect(await refused(env, 'invoice.reopen', { id: first['id'] })).toMatchObject({ code: 'reason_required' });

    const reopened = await run(env, 'invoice.reopen', { id: first['id'], reason: 'Falsche Leistungsbeschreibung' }, user, '2026-06-03T09:00:00Z');
    expect(reopened['episode']).toMatchObject({ policy: 'with_warning', reason: 'Falsche Leistungsbeschreibung', leftMarie: { left: true, kind: 'download' } });
    // the released version is replaced: the issue date defaults to the day of the reopening
    expect(reopened['document']).toMatchObject({ issueDate: '2026-06-03', dueDate: '2026-06-17' });
    await run(env, 'invoice.draft.update', { id: first['id'], lines: [{ description: 'Fotoshooting, Studio, 2 Stunden', unitPrice: 1000_00 }] });
    const checked = await run(env, 'invoice.validate', { id: first['id'] });
    expect(checked['requiredNotes'].map((n: any) => n.key)).toEqual(['AT:invoice_note.replaces_earlier_version']);

    const second = await run(env, 'invoice.issue', { id: first['id'] }, user, '2026-06-03T09:00:00Z');
    expect(second).toMatchObject({ revision: 2, number: first['number'], embeddedXml: true });
    expect(second['legalNotes'][0]).toMatchObject({ key: 'AT:invoice_note.replaces_earlier_version', wordingNeedsReview: true });
    expect(second['legalNotes'][0]['texts']).toEqual({
      'de-AT': 'Berichtigte Rechnung. Ersetzt die Fassung vom 10.05.2026.',
      en: 'Corrected invoice. Replaces the version of 10 May 2026.',
    });
    const revisions = (await get(first['id']))['revisions'];
    expect(revisions[0]).toMatchObject({ supersededByRevision: 2, reason: 'Falsche Leistungsbeschreibung', policy: 'with_warning', leftMarie: { left: true, kind: 'download' } });
  });

  it('a payment blocks reopening, in every state of the payment; after the payment was reversed it is allowed again', async () => {
    const first = await issued();
    const paid = await run(env, 'invoice.record_payment', { id: first['id'], paymentDate: '2026-06-03', amount: 1200_00, account: 'bank' });
    expect(await refused(env, 'invoice.reopen', { id: first['id'] })).toMatchObject({ code: 'has_payments' });
    await run(env, 'journal.post', { id: paid['entry'].id });
    expect((await get(first['id']))['reopen']).toMatchObject({ allowed: false, reasonCode: 'has_payments' });
    expect(await refused(env, 'invoice.reopen', { id: first['id'] })).toMatchObject({ code: 'has_payments' });
    await run(env, 'journal.reverse', { id: paid['entry'].id });
    expect((await run(env, 'invoice.reopen', { id: first['id'] }))['document']['reopened']).toBe(true);
  });

  it('cancelled invoices and cancellation documents cannot be reopened', async () => {
    const first = await issued();
    const result = await run(env, 'invoice.cancel', { id: first['id'] });
    expect(await refused(env, 'invoice.reopen', { id: first['id'] })).toMatchObject({ code: 'already_cancelled' });
    expect(await refused(env, 'invoice.reopen', { id: result['cancellation']['id'] })).toMatchObject({ code: 'wrong_status' });
  });

  it('reopen.cancel puts the revision back unchanged: same file, no new revision, the episode kept', async () => {
    const first = await issued();
    await run(env, 'invoice.reopen', { id: first['id'] });
    await run(env, 'invoice.draft.update', { id: first['id'], lines: [{ description: 'Geändert', unitPrice: 5_00 }], headerText: 'x' });
    const restored = await run(env, 'invoice.reopen.cancel', { id: first['id'] });
    expect(restored['document']).toMatchObject({ status: 'issued', number: first['number'], revision: 1, pdfFileId: first['pdfFileId'], contentHash: first['contentHash'], headerText: null });
    expect(restored['document']['lines'][0]).toMatchObject({ description: 'Fotoshooting', net: 1000_00 });
    expect(restored['episode']).toMatchObject({ state: 'cancelled', revision: 1 });
    const state = await get(first['id']);
    expect(state['revisions']).toHaveLength(1);
    expect(state['reopen']).toMatchObject({ allowed: true });
    expect(await refused(env, 'invoice.reopen.cancel', { id: first['id'] })).toMatchObject({ code: 'not_reopened' });
  });

  it('issuing again without any change is refused: restore instead', async () => {
    const first = await issued();
    await run(env, 'invoice.reopen', { id: first['id'] });
    expect(await refused(env, 'invoice.issue', { id: first['id'] })).toMatchObject({ code: 'nothing_changed' });
    expect((await get(first['id']))['document']['reopened']).toBe(true);
  });

  it('agents: reopen and the policy wait for a human with a meaningful preview; an agent fetching the PDF counts as leaving MARIE', async () => {
    const first = await issued();
    const held = await env.executor.execute('invoice.reopen', { id: first['id'], reason: 'Tippfehler' }, context(agent, 'mcp'));
    expect(held).toMatchObject({ status: 'confirmation_required' });
    const preview = (held as { preview: any }).preview.wouldReopen;
    expect(preview).toMatchObject({
      number: first['number'],
      revision: 1,
      recipient: { name: 'Beispiel Handels GmbH', vatId: 'ATU87654321' },
      policy: 'until_released',
      leftMarie: { left: false },
      decision: { allowed: true, reasonCode: 'ok' },
      reason: 'Tippfehler',
    });
    expect((await get(first['id']))['document']['status']).toBe('issued');
    const approved = await env.executor.approve((held as { pendingActionId: string }).pendingActionId, context(user));
    expect(approved).toMatchObject({ status: 'executed' });
    expect((await get(first['id']))['document']['reopened']).toBe(true);
    await run(env, 'invoice.reopen.cancel', { id: first['id'] });

    // an agent reads the PDF: from then on the revision has left
    await run(env, 'invoice.get_file', { id: first['id'] }, agent);
    expect(env.accessLog.entries.at(-1)).toMatchObject({ kind: 'agent', actorType: 'agent' });
    expect((await get(first['id']))['revisions'][0]['leftMarie']).toMatchObject({ left: true, kind: 'agent' });
    expect(await refused(env, 'invoice.reopen', { id: first['id'] })).toMatchObject({ code: 'left_marie' });
    // and an agent never restores alone either
    expect((await env.executor.execute('invoice.reopen.cancel', { id: first['id'] }, context(agent, 'mcp'))).status).toBe('confirmation_required');
  });

  it('the audit log carries reason, policy and the left-MARIE state of every reopen, and each re-issue and policy change', async () => {
    const first = await issued();
    await run(env, 'invoice_policy.set', { policy: 'with_warning' });
    await run(env, 'invoice.get_file', { id: first['id'] });
    await run(env, 'invoice.reopen', { id: first['id'], reason: 'Tippfehler' });
    await run(env, 'invoice.draft.update', { id: first['id'], headerText: 'Neu' });
    await run(env, 'invoice.issue', { id: first['id'] });
    const events = env.audit.events(ORG).map((event) => ({ command: event.command, input: event.input as any, output: event.output as any }));
    const policy = events.find((e) => e.command === 'invoice_policy.set');
    expect(policy?.output).toMatchObject({ policy: 'with_warning', previousPolicy: 'until_released' });
    const reopen = events.find((e) => e.command === 'invoice.reopen');
    expect(reopen?.input).toMatchObject({ reason: 'Tippfehler' });
    expect(reopen?.output.episode).toMatchObject({ policy: 'with_warning', reason: 'Tippfehler', leftMarie: { left: true, kind: 'download' } });
    const reissue = events.filter((e) => e.command === 'invoice.issue').at(-1);
    expect(reissue?.output).toMatchObject({ revision: 2, number: first['number'] });
  });
});
