import { useBlocker } from '@tanstack/react-router';
import { useId, useRef } from 'react';
import { useI18n } from '../../i18n';
import { Dialog } from '../../ui/Dialog';

interface Place {
  readonly pathname: string;
  readonly search: object;
}

/**
 * Asks before a step with unsaved input is left (another step, another page, closing the tab). The same blocker and
 * wording as the receipt review; here the person can only stay or discard, because each step saves with its own button.
 */
export function UnsavedGuard({ dirty, blocks }: { dirty: boolean; /** Which changes of the address count as leaving; without it, every one. */ blocks?: (current: Place, next: Place) => boolean }) {
  const { t } = useI18n();
  const titleId = useId();
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const blocker = useBlocker({ shouldBlockFn: ({ current, next }) => dirtyRef.current && (blocks?.(current, next) ?? true), enableBeforeUnload: () => dirtyRef.current, withResolver: true });
  return (
    <Dialog open={blocker.status === 'blocked'} onClose={() => blocker.reset?.()} labelledBy={titleId}>
      <div className="stack">
        <h2 id={titleId}>{t('review.leave.title')}</h2>
        <p>{t('review.leave.body')}</p>
        <div className="cluster">
          <button type="button" className="btn btn-primary" onClick={() => blocker.reset?.()}>
            {t('review.leave.stay')}
          </button>
          <button type="button" className="btn btn-danger" onClick={() => blocker.proceed?.()} data-testid="import-leave-discard">
            {t('review.leave.discard')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
