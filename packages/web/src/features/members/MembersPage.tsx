import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState, type FormEvent } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { useCan, useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { parseDateText, isoToInput } from '../../lib/dateInput';
import { useCopy } from '../../lib/hooks';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { Field, TextField } from '../../ui/Field';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { INVITABLE_LEVELS, endOfDayInstant, isAdvisorLevel, localIsoDate, memberState, type InvitableLevel, type Invitation, type Member } from './membersModel';

type InviteResult = CommandOutput<'member.invite'>;

/** The one sentence per level that says what it may and may not do (ADR-0048, section 3). */
function LevelSelect({ value, onChange, disabled = false }: { value: InvitableLevel; onChange: (level: InvitableLevel) => void; disabled?: boolean }) {
  const { t } = useI18n();
  return (
    <Field label={t('members.invite.level')} hint={t(`members.level.${value}.text`)}>
      {(aria) => (
        <select className="select" {...aria} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as InvitableLevel)}>
          {INVITABLE_LEVELS.map((level) => (
            <option key={level} value={level}>
              {t(`members.level.${level}`)}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

/** An empty text is "no end"; a date must lie in the future. */
function endDateProblem(text: string, t: ReturnType<typeof useI18n>['t']): { iso: string | undefined; problem: string | undefined } {
  if (text.trim() === '') return { iso: undefined, problem: undefined };
  const parsed = parseDateText(text);
  if (!parsed.ok) return { iso: undefined, problem: t(parsed.code === 'impossible' ? 'date.error.impossible' : 'date.error.invalid') };
  if (parsed.iso <= todayIso()) return { iso: undefined, problem: t('members.invite.endPast') };
  return { iso: parsed.iso, problem: undefined };
}

function AgentSwitch({ checked, onChange, advisor }: { checked: boolean; onChange: (value: boolean) => void; advisor: boolean }) {
  const { t } = useI18n();
  const hintId = useId();
  return (
    <div>
      <label className="check">
        <input type="checkbox" checked={checked} aria-describedby={hintId} onChange={(event) => onChange(event.target.checked)} />
        <span>{t('members.invite.agent')}</span>
      </label>
      <p className="hint" id={hintId}>
        {advisor ? t('members.invite.agent.advisor') : t('members.invite.agent.member')}
      </p>
    </div>
  );
}

function InviteForm({ mailReady, onClose }: { mailReady: boolean; onClose: () => void }) {
  const { t, date } = useI18n();
  const client = useQueryClient();
  const { copy, copied, failed } = useCopy();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [level, setLevel] = useState<InvitableLevel>('advisor_books');
  const [until, setUntil] = useState('');
  const [agent, setAgent] = useState(false);
  const [send, setSend] = useState(false);
  const [showMissing, setShowMissing] = useState(false);
  const [result, setResult] = useState<InviteResult | undefined>(undefined);
  const mutation = useMutation({
    mutationFn: (input: Parameters<typeof callCommand<'member.invite'>>[1]) => callCommand('member.invite', input),
    onSuccess: async (answer) => {
      setResult(answer);
      await client.invalidateQueries({ queryKey: ['command', 'member.list'] });
    },
  });
  const { iso, problem } = endDateProblem(until, t);

  const pick = (next: InvitableLevel): void => {
    setLevel(next);
    setAgent(next === 'member');
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    if (name.trim() === '' || email.trim() === '' || problem !== undefined) return;
    mutation.mutate({
      displayName: name.trim(),
      email: email.trim(),
      role: level,
      agentsAllowed: agent,
      ...(iso !== undefined && { membershipExpiresAt: endOfDayInstant(iso) }),
      ...(mailReady && send && { send: true }),
    });
  };

  if (result !== undefined) {
    const runsUntil = date(result.expiresAt.slice(0, 10));
    return (
      <div className="stack" data-testid="invitation-result">
        <Alert kind="ok">{t('members.invite.done')}</Alert>
        {result.mailed && <p>{t('members.invite.mailed', { email: email.trim().toLowerCase() })}</p>}
        {!result.mailed && mailReady && send && <Alert kind="warn">{t('members.invite.notMailed', { reason: result.mailError ?? t('members.invite.notMailed.unknown') })}</Alert>}
        <Field label={t('members.invite.link')}>
          {(aria) => <input className="input mono" {...aria} readOnly value={result.link} onFocus={(event) => event.currentTarget.select()} />}
        </Field>
        <div>
          <button type="button" className="btn" onClick={() => void copy(result.link)}>
            <Icon name={copied ? 'check' : 'copy'} />
            <span>{copied ? t('action.copied') : t('members.invite.copy')}</span>
          </button>
        </div>
        {failed && <small className="field-error">{t('action.copyFailed')}</small>}
        <p className="muted">{t('members.invite.once', { date: runsUntil })}</p>
        <div>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {t('members.invite.close')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      {mutation.error !== null && <ErrorNotice error={mutation.error} />}
      <TextField label={t('members.invite.name')} name="name" autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} error={showMissing && name.trim() === '' ? t('form.required') : undefined} />
      <TextField
        label={t('members.invite.email')}
        type="email"
        name="email"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        error={showMissing && email.trim() === '' ? t('form.required') : undefined}
      />
      <LevelSelect value={level} onChange={pick} />
      <DateField label={t('members.invite.until')} hint={t('members.invite.until.hint')} text={until} onTextChange={setUntil} name="until" error={showMissing ? problem : undefined} />
      <AgentSwitch checked={agent} onChange={setAgent} advisor={isAdvisorLevel(level)} />
      {mailReady && (
        <div>
          <label className="check">
            <input type="checkbox" checked={send} onChange={(event) => setSend(event.target.checked)} />
            <span>{t('members.invite.send')}</span>
          </label>
          <p className="hint">{t('members.invite.send.hint')}</p>
        </div>
      )}
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={mutation.isPending}>
          {t('members.invite.submit')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('members.invite.cancel')}
        </button>
      </div>
    </form>
  );
}

function EditForm({ member, onClose, onDone }: { member: Member; onClose: () => void; onDone: (member: Member) => void }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const startDate = member.expiresAt === null ? '' : isoToInput(localIsoDate(member.expiresAt));
  const [level, setLevel] = useState<InvitableLevel>(member.role as InvitableLevel);
  const [until, setUntil] = useState(startDate);
  const [agent, setAgent] = useState(member.agentsAllowed);
  const [showProblem, setShowProblem] = useState(false);
  const mutation = useMutation({
    mutationFn: (input: Parameters<typeof callCommand<'member.update'>>[1]) => callCommand('member.update', input),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['command', 'member.list'] });
      onDone(member);
    },
  });
  const unchangedDate = until === startDate;
  // An end date that was not touched stays as it is, also when it lies in the past of "tomorrow" (it may be today).
  const { iso, problem } = unchangedDate ? { iso: undefined, problem: undefined } : endDateProblem(until, t);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowProblem(true);
    if (problem !== undefined) return;
    const patch = {
      id: member.id,
      ...(level !== member.role && { role: level }),
      ...(agent !== member.agentsAllowed && { agentsAllowed: agent }),
      ...(!unchangedDate && { expiresAt: iso === undefined ? null : endOfDayInstant(iso) }),
    };
    if (Object.keys(patch).length === 1) onClose();
    else mutation.mutate(patch);
  };

  return (
    <form className="stack" onSubmit={submit} noValidate>
      {mutation.error !== null && <ErrorNotice error={mutation.error} />}
      <LevelSelect value={level} onChange={setLevel} />
      <DateField label={t('members.invite.until')} hint={t('members.invite.until.hint')} text={until} onTextChange={setUntil} name="until" error={showProblem ? problem : undefined} />
      <AgentSwitch checked={agent} onChange={setAgent} advisor={isAdvisorLevel(level)} />
      {member.agentsAllowed && !agent && <p className="muted">{t('members.edit.agentOff')}</p>}
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={mutation.isPending}>
          {t('members.edit.save')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('members.invite.cancel')}
        </button>
      </div>
    </form>
  );
}

function EndForm({ member, onClose, onDone }: { member: Member; onClose: () => void; onDone: (member: Member) => void }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => callCommand('member.end', { id: member.id }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['command', 'member.list'] });
      onDone(member);
    },
  });
  return (
    <div className="stack">
      <p>{t('members.end.stays')}</p>
      <p>{t('members.end.stops')}</p>
      <p className="muted">{t('members.end.again')}</p>
      {mutation.error !== null && <ErrorNotice error={mutation.error} />}
      <div className="cluster">
        <button type="button" className="btn btn-danger" disabled={mutation.isPending} onClick={() => mutation.mutate()}>
          {t('members.end.confirm')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('members.end.cancel')}
        </button>
      </div>
    </div>
  );
}

/** What the owner sees of another member's work: when the person was last active, and the way to the list (new entries first). */
function ActivityLine({ member }: { member: Member }) {
  const { t, dateTime } = useI18n();
  return (
    <>
      <br />
      <span className="muted" data-testid="member-last-active">
        {member.lastActiveAt === null ? t('members.activity.never') : t('members.activity.last', { time: dateTime(member.lastActiveAt) })}
      </span>
      <br />
      {member.unseenCount > 0 ? (
        <Link to="/settings/members/$memberId/activity" params={{ memberId: member.id }} data-testid="member-activity-new">
          {member.unseenCapped ? t('members.activity.newMany', { count: member.unseenCount }) : t('members.activity.newCount', { count: member.unseenCount })}
        </Link>
      ) : (
        <Link to="/settings/members/$memberId/activity" params={{ memberId: member.id }} data-testid="member-activity-link">
          {t('members.activity.what', { name: member.name })}
        </Link>
      )}
    </>
  );
}

function MemberCell({ member, you, activity }: { member: Member; you: boolean; activity: boolean }) {
  const { t } = useI18n();
  return (
    <>
      <strong>{member.name}</strong> {you && <span className="muted">{t('members.you')}</span>}
      <br />
      <span className="muted">{member.email}</span>
      {activity && !you && <ActivityLine member={member} />}
    </>
  );
}

type Dialogs = { kind: 'invite' } | { kind: 'edit'; member: Member } | { kind: 'end'; member: Member } | undefined;

export function MembersPage() {
  const { t, date } = useI18n();
  const session = useSession();
  const canRead = useCan('members:read');
  const canWrite = useCan('members:write');
  const canMail = useCan('mail_settings:read');
  const client = useQueryClient();
  const list = useCommandQuery('member.list', {}, { enabled: canRead, staleTime: 0 });
  const mail = useCommandQuery('mail_settings.get', {}, { enabled: canMail && canWrite });
  const [dialog, setDialog] = useState<Dialogs>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const titleId = useId();
  const revoke = useMutation({
    mutationFn: (invitation: Invitation) => callCommand('member.revoke_invitation', { id: invitation.id }),
    onSuccess: async (_answer, invitation) => {
      setNotice(t('members.invitations.revoked', { name: invitation.name }));
      await client.invalidateQueries({ queryKey: ['command', 'member.list'] });
    },
  });

  const close = (): void => setDialog(undefined);
  const now = new Date();
  const members = list.data?.members ?? [];
  const active = members.filter((member) => memberState(member, now) === 'active');
  const gone = members.filter((member) => memberState(member, now) !== 'active');
  const mailReady = mail.data?.configured === true;
  const dialogTitle =
    dialog === undefined
      ? ''
      : dialog.kind === 'invite'
        ? t('members.invite.title')
        : dialog.kind === 'edit'
          ? t('members.edit.title', { name: dialog.member.name })
          : t('members.end.title', { name: dialog.member.name });

  return (
    <>
      <PageHeader
        title={t('members.title')}
        lead={t('members.lead')}
        actions={
          canWrite ? (
            <button type="button" className="btn btn-primary" onClick={() => setDialog({ kind: 'invite' })}>
              {t('members.invite.open')}
            </button>
          ) : undefined
        }
      />
      <div className="stack-lg">
        <p>
          <Link to="/settings" className="btn btn-quiet btn-sm">
            {t('members.back')}
          </Link>
        </p>
        {notice !== undefined && <Alert kind="ok">{notice}</Alert>}
        {revoke.error !== null && <ErrorNotice error={revoke.error} />}
        {!canRead ? (
          <p role="status">{t('members.noAccess')}</p>
        ) : list.isError && list.data === undefined ? (
          <ErrorNotice error={list.error} />
        ) : list.data === undefined ? (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        ) : (
          <>
            <section className="stack" aria-labelledby="members-active">
              <h2 id="members-active" className="h3">
                {t('members.active.title')}
              </h2>
              {active.length === 0 ? (
                <p>{t('members.active.empty')}</p>
              ) : (
                <div className="table-wrap" role="region" tabIndex={0} aria-label={t('members.active.title')}>
                  <table data-testid="members-active">
                    <thead>
                      <tr>
                        <th scope="col">{t('members.col.person')}</th>
                        <th scope="col">{t('members.col.level')}</th>
                        <th scope="col">{t('members.col.until')}</th>
                        <th scope="col">{t('members.col.agent')}</th>
                        <th scope="col">
                          <span className="visually-hidden">{t('members.col.actions')}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {active.map((member) => {
                        const you = member.userId === session.user.id;
                        const editable = canWrite && !you && member.role !== 'owner';
                        return (
                          <tr key={member.id} data-member-id={member.id}>
                            <td>
                              <MemberCell member={member} you={you} activity={canRead} />
                            </td>
                            <td>{t(`members.level.${member.role}`)}</td>
                            <td>{member.expiresAt === null ? t('members.until.none') : date(localIsoDate(member.expiresAt))}</td>
                            <td>{member.agentsAllowed ? t('members.agent.yes') : t('members.agent.no')}</td>
                            <td>
                              {editable && (
                                <div className="cluster">
                                  <button type="button" className="btn btn-sm" aria-label={t('members.edit.label', { name: member.name })} onClick={() => setDialog({ kind: 'edit', member })}>
                                    <span aria-hidden="true">{t('members.edit.open')}</span>
                                  </button>
                                  <button type="button" className="btn btn-sm btn-danger" aria-label={t('members.end.label', { name: member.name })} onClick={() => setDialog({ kind: 'end', member })}>
                                    <span aria-hidden="true">{t('members.end.open')}</span>
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="stack" aria-labelledby="members-invitations">
              <h2 id="members-invitations" className="h3">
                {t('members.invitations.title')}
              </h2>
              {list.data.invitations.length === 0 ? (
                <p>{t('members.invitations.empty')}</p>
              ) : (
                <div className="table-wrap" role="region" tabIndex={0} aria-label={t('members.invitations.title')}>
                  <table data-testid="members-invitations">
                    <thead>
                      <tr>
                        <th scope="col">{t('members.col.person')}</th>
                        <th scope="col">{t('members.col.level')}</th>
                        <th scope="col">{t('members.col.until')}</th>
                        <th scope="col">
                          <span className="visually-hidden">{t('members.col.actions')}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {list.data.invitations.map((invitation) => (
                        <tr key={invitation.id}>
                          <td>
                            <strong>{invitation.name}</strong>
                            <br />
                            <span className="muted">{invitation.email}</span>
                          </td>
                          <td>{t(`members.level.${invitation.role}`)}</td>
                          <td>{date(invitation.expiresAt.slice(0, 10))}</td>
                          <td>
                            {canWrite && (
                              <button type="button" className="btn btn-sm" disabled={revoke.isPending} aria-label={t('members.invitations.revoke.label', { name: invitation.name })} onClick={() => revoke.mutate(invitation)}>
                                <span aria-hidden="true">{t('members.invitations.revoke')}</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {gone.length > 0 && (
              <section className="stack-sm" aria-labelledby="members-ended">
                <h2 id="members-ended" className="h3 muted">
                  {t('members.ended.title')}
                </h2>
                <ul className="muted" data-testid="members-ended">
                  {gone.map((member) => {
                    const state = memberState(member, now);
                    const when = state === 'ended' ? (member.endedAt as string) : (member.expiresAt as string);
                    return (
                      <li key={member.id}>
                        {member.name} ({member.email}), {t(`members.level.${member.role}`)}, {t(state === 'ended' ? 'members.ended.at' : 'members.ended.expired', { date: date(localIsoDate(when)) })}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
      <Dialog open={dialog !== undefined} onClose={close} labelledBy={titleId} wide>
        {dialog !== undefined && (
          <div className="stack">
            <h2 id={titleId}>{dialogTitle}</h2>
            {dialog.kind === 'invite' && <InviteForm mailReady={mailReady} onClose={close} />}
            {dialog.kind === 'edit' && (
              <EditForm
                member={dialog.member}
                onClose={close}
                onDone={(member) => {
                  setNotice(t('members.edit.saved', { name: member.name }));
                  close();
                }}
              />
            )}
            {dialog.kind === 'end' && (
              <EndForm
                member={dialog.member}
                onClose={close}
                onDone={(member) => {
                  setNotice(t('members.end.done', { name: member.name }));
                  close();
                }}
              />
            )}
          </div>
        )}
      </Dialog>
    </>
  );
}
