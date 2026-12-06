import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import styles from './Import.module.css';

/**
 * At the top of the two mapping pages while a row is not decided (ADR-0038, section 7): an external agent may propose, the person confirms every row.
 * Folded; it says what the agent's provider sees and links to the help page that shows how to connect one.
 */
export function AgentBox({ kind }: { kind: 'account' | 'invoice' }) {
  const { t } = useI18n();
  return (
    <details className={`card ${styles['agentBox']}`} data-testid="import-agent-box">
      <summary>{t('import.agent.title')}</summary>
      <div className="stack">
        <p>{t('import.agent.lead')}</p>
        <p>{t(kind === 'account' ? 'import.agent.sees.account' : 'import.agent.sees.invoice')}</p>
        <p className="muted">{t('import.agent.confirm')}</p>
        <p>
          <Link to="/settings/import/agent" data-testid="import-agent-help-link">
            {t('import.agent.helpLink')}
          </Link>
        </p>
      </div>
    </details>
  );
}
