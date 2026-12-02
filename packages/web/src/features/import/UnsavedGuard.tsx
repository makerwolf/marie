import { useBlocker } from '@tanstack/react-router';
import { useRef } from 'react';
import { useI18n } from '../../i18n';
import { Dialog } from '../../ui/Dialog';

/**
 * Asks before a step with unsaved input is left (another step, another page, closing the tab). The same blocker and
 * wording as the receipt review; here the person can only stay or discard, because each step saves with its own button.
 */
export function UnsavedGuard({ dirty }: { dirty: boolean }) {
  const { t } = useI18n();
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const blocker = useBlocker({ shouldBlockFn: () => dirtyRef.current, enableBeforeUnload: () => dirtyRef.current, withResolver: true });
  return (
    <Dialog open={blocker.status === 'blocked'} onClose={() => blocker.reset?.()} labelledBy="import-leave-title">
      <div className="stack">
        <h2 id="import-leave-title">{t('review.leave.title')}</h2>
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
