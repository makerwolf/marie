import { useState, type ReactNode } from 'react';
import { useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import type { Transaction } from './bankModel';
import { useStrongView } from './strongView';
import styles from './Bank.module.css';

/**
 * The rare ways to deal with an open movement, closed until the person opens them. A proposal of a settlement inside opens the group by
 * itself, so that nothing MARIE proposes is hidden. What the person chose counts from then on. Give it the transaction's id as its key.
 */
export function MoreWays({ transaction, onClose, children }: { transaction: Transaction; onClose: () => void; children: ReactNode }) {
  const { t } = useI18n();
  const view = useStrongView(transaction);
  const bank = useCan('bank:write');
  const ledger = useCan('ledger:write');
  const receipts = useCan('receipts:write');
  const [chosen, setChosen] = useState<boolean | undefined>(undefined);
  // As SettleSection: a proposal is shown only to a person who may book it.
  const proposes = bank && ledger && receipts && view.ready && view.proposals.length > 0;
  return (
    <details
      className={styles['partDetails']}
      open={chosen ?? proposes}
      onToggle={(event) => {
        // The toggle of a part payment or a search inside does not bubble in a browser; in React it does.
        if (event.target !== event.currentTarget) return;
        const isOpen = event.currentTarget.open;
        setChosen(isOpen);
        if (!isOpen) onClose();
      }}
      data-testid="bank-more"
    >
      <summary>{t('bankTx.more')}</summary>
      <div className="stack-lg">{children}</div>
    </details>
  );
}
