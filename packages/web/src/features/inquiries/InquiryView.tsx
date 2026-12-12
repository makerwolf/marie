import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Field } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import styles from './Inquiries.module.css';
import { InquiryStateMark } from './InquiryRow';
import { SubjectLink } from './SubjectLink';
import { TEXT_MAX, invalidateInquiries } from './inquiryModel';

type Post = CommandOutput<'inquiry.get'>['posts'][number];

function PostText({ text }: { text: string }) {
  return <p className={styles['text']}>{text}</p>;
}

function SentPost({ post }: { post: Post }) {
  const { t, dateTime } = useI18n();
  return (
    <li className={styles['post']} data-own={post.own} data-testid="inquiry-post">
      <p className={styles['postHead']}>
        <strong>{t('inq.post.by', { name: post.authorName, side: t(`inq.side.${post.side}`) })}</strong>
        {post.own && <span className="muted">{t('inq.post.own')}</span>}
        {post.sentAt !== null && <span className="muted">{dateTime(post.sentAt)}</span>}
      </p>
      <PostText text={post.text} />
    </li>
  );
}

/** A draft of the caller's agent: it stands apart; nothing has gone out until the person sends it. */
function DraftPost({ post, onDone }: { post: Post; onDone: (message: string) => void }) {
  const { t, dateTime } = useI18n();
  const client = useQueryClient();
  const send = useMutation({
    mutationFn: () => callCommand('inquiry.send_draft', { postId: post.id }),
    onSuccess: async () => {
      await invalidateInquiries(client);
      onDone(t('inq.view.draft.sent'));
    },
  });
  const discard = useMutation({
    mutationFn: () => callCommand('inquiry.discard_draft', { postId: post.id }),
    onSuccess: async () => {
      await invalidateInquiries(client);
      onDone(t('inq.view.draft.discarded'));
    },
  });
  const busy = send.isPending || discard.isPending;
  return (
    <li className={`${styles['post']} ${styles['draft']}`} data-testid="inquiry-draft">
      <p className={styles['postHead']}>
        <strong>{t('inq.draftMark')}</strong>
        <span className="muted">{dateTime(post.createdAt)}</span>
      </p>
      <PostText text={post.text} />
      {send.error !== null && <ErrorNotice error={send.error} />}
      {discard.error !== null && <ErrorNotice error={discard.error} />}
      <div className="cluster">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => send.mutate()}>
          {t('inq.view.draft.send')}
        </button>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => discard.mutate()}>
          {t('inq.view.draft.discard')}
        </button>
      </div>
    </li>
  );
}

function ReplyForm({ inquiryId, onSent }: { inquiryId: string; onSent: () => void }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [text, setText] = useState('');
  const [missing, setMissing] = useState(false);
  const post = useMutation({
    mutationFn: () => callCommand('inquiry.post', { inquiryId, text: text.trim() }),
    onSuccess: async () => {
      setText('');
      setMissing(false);
      await invalidateInquiries(client);
      onSent();
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (text.trim() === '') {
      setMissing(true);
      return;
    }
    post.mutate();
  };
  return (
    <form className="stack-sm" onSubmit={submit} noValidate data-testid="inquiry-reply">
      {post.error !== null && <ErrorNotice error={post.error} />}
      <Field label={t('inq.view.reply')} error={missing && text.trim() === '' ? t('form.required') : undefined}>
        {(aria) => <textarea className="input" rows={4} maxLength={TEXT_MAX} {...aria} value={text} onChange={(event) => setText(event.target.value)} />}
      </Field>
      <div>
        <button type="submit" className="btn btn-primary" disabled={post.isPending}>
          {t('inq.view.reply.send')}
        </button>
      </div>
    </form>
  );
}

/**
 * One inquiry: the thing it is about, the posts in order, the state, a field for a further post, "Erledigt" for who may set it, and the caller's
 * own drafts apart. Opening the view marks the inquiry read; the number of posts that were new stays shown while the view is open.
 */
export function InquiryView({ inquiryId }: { inquiryId: string }) {
  const { t, dateTime } = useI18n();
  const client = useQueryClient();
  const session = useSession();
  const headingId = useId();
  const detail = useCommandQuery('inquiry.get', { id: inquiryId }, { staleTime: 0 });
  const [notice, setNotice] = useState<string | undefined>(undefined);
  // What was new when the view opened: the count of the first answer. The mark below raises the person's mark, the count in the answer then falls.
  const [newOnOpen, setNewOnOpen] = useState<number | undefined>(undefined);
  const marked = useRef<string | undefined>(undefined);
  // The unread count already added to `newOnOpen`; only growth beyond it is new (a refetch with the same count, or a failed mark, must not count again).
  const counted = useRef(0);
  const canWrite = session.scopes.includes('inquiries:write');
  const mark = useMutation({
    mutationFn: () => callCommand('inquiry.mark_read', { inquiryId }),
    onSuccess: () => invalidateInquiries(client),
  });
  const done = useMutation({
    mutationFn: () => callCommand('inquiry.set_done', { inquiryId }),
    onSuccess: async () => {
      await invalidateInquiries(client);
      setNotice(t('inq.view.done.set'));
    },
  });
  const unread = detail.data?.inquiry.unread;
  useEffect(() => {
    if (unread === undefined || !canWrite) return;
    if (marked.current !== inquiryId) {
      marked.current = inquiryId;
      counted.current = unread;
      setNewOnOpen(unread);
      if (unread > 0) mark.mutate();
    } else {
      const fresh = unread - counted.current;
      counted.current = unread;
      // A post of the other side arrived while the view is open and was read here.
      if (fresh > 0) setNewOnOpen((current) => (current ?? 0) + fresh);
      if (unread > 0 && !mark.isPending) mark.mutate();
    }
    // The mutation object changes on every render; the view marks when the count of unread posts is known or grows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unread, inquiryId, canWrite]);

  if (detail.isError && detail.data === undefined) {
    return (
      <>
        <PageHeader title={t('inq.view.title')} />
        <div className="stack">
          <ErrorNotice error={detail.error} />
          <p>
            <Link to="/inquiries">{t('inq.view.back')}</Link>
          </p>
        </div>
      </>
    );
  }
  if (detail.data === undefined) {
    return (
      <>
        <PageHeader title={t('inq.view.title')} />
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      </>
    );
  }

  const { inquiry, posts } = detail.data;
  const sent = posts.filter((post) => post.state === 'sent');
  const drafts = posts.filter((post) => post.state === 'draft');
  const mayDone = canWrite && inquiry.state !== 'done' && inquiry.postCount > 0 && (inquiry.askedBy.id === session.user.id || session.organization.role === 'owner');
  return (
    <>
      <PageHeader title={t('inq.view.title')} lead={t('inq.view.asked', { name: inquiry.askedBy.name, side: t(`inq.side.${inquiry.askingSide}`), date: dateTime(inquiry.createdAt) })} actions={<Link to="/inquiries" className="btn btn-sm">{t('inq.view.back')}</Link>} />
      <div className="stack-lg">
        <div className="stack-sm">
          <p data-testid="inquiry-subject">{inquiry.subject === null ? t('inq.subject.general') : <SubjectLink subject={inquiry.subject} />}</p>
          <p className="cluster">
            <span className="muted">{t('inq.view.state')}:</span> <InquiryStateMark state={inquiry.state} />
          </p>
          {newOnOpen !== undefined && newOnOpen > 0 && (
            <p>
              <strong data-testid="inquiry-new">{t('inq.view.new', { count: newOnOpen })}</strong>
            </p>
          )}
          {inquiry.state === 'done' && inquiry.doneAt !== null && (
            <Alert kind="info" live={false}>
              <span data-testid="inquiry-done-note">{t('inq.view.doneNote', { date: dateTime(inquiry.doneAt) })}</span>
            </Alert>
          )}
          {notice !== undefined && (
            <Alert kind="ok">
              <span>{notice}</span>
            </Alert>
          )}
        </div>

        <section className="stack-sm" aria-labelledby={headingId}>
          <h2 id={headingId} className="h3">
            {t('inq.view.posts')}
          </h2>
          {sent.length === 0 ? (
            <p className="muted">{t('inq.view.noPosts')}</p>
          ) : (
            <ol className={styles['posts']} data-testid="inquiry-posts">
              {sent.map((post) => (
                <SentPost key={post.id} post={post} />
              ))}
            </ol>
          )}
        </section>

        {drafts.length > 0 && (
          <section className="stack-sm" aria-labelledby={`${headingId}-drafts`} data-testid="inquiry-drafts">
            <h2 id={`${headingId}-drafts`} className="h3">
              {t('inq.view.drafts')}
            </h2>
            <p className="muted">{t('inq.view.drafts.note')}</p>
            <ul className={styles['posts']}>
              {drafts.map((post) => (
                <DraftPost key={post.id} post={post} onDone={setNotice} />
              ))}
            </ul>
          </section>
        )}

        {canWrite && (
          <div className="stack">
            <ReplyForm inquiryId={inquiryId} onSent={() => setNotice(t('inq.view.reply.sent'))} />
            {mayDone && (
              <div className="stack-sm">
                {done.error !== null && <ErrorNotice error={done.error} />}
                <div>
                  <button type="button" className="btn" disabled={done.isPending} onClick={() => done.mutate()} data-testid="inquiry-done">
                    {t('inq.view.done')}
                  </button>
                </div>
                <p className="hint">{t('inq.view.done.hint')}</p>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
