import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import { useI18n } from '../../i18n';
import { useCopy } from '../../lib/hooks';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { CALLBACK_PORT } from '../agents/AgentsPage';
import styles from './Import.module.css';

/** The client id of the application the server registers for Claude Code on a local installation (docs/DEPLOYMENT.md). */
export const AGENT_CLIENT_ID = 'marie-local-agent';

/** The line for Claude Code, with the address of this installation (the page's own origin). */
export const agentConnectLine = (origin: string): string => `claude mcp add --transport http --client-id ${AGENT_CLIENT_ID} --callback-port ${CALLBACK_PORT} marie ${origin}/mcp`;

function CopyLine({ label, text, rows, testId }: { label: string; text: string; rows: number; testId: string }) {
  const { t } = useI18n();
  const { copy, copied, failed } = useCopy();
  const id = useId();
  return (
    <div className={styles['command']}>
      <label htmlFor={id} className="visually-hidden">
        {label}
      </label>
      <textarea id={id} className={`input mono ${styles['commandLine']}`} readOnly rows={rows} value={text} onFocus={(event) => event.currentTarget.select()} data-testid={testId} />
      <button type="button" className="btn" onClick={() => void copy(text)}>
        <Icon name={copied ? 'check' : 'copy'} />
        <span>{copied ? t('import.agent.copied') : t('import.agent.copy')}</span>
      </button>
      {failed && <small className="field-error">{t('action.copyFailed')}</small>}
    </div>
  );
}

/** How to connect an agent to this installation for the mappings of the import (ADR-0038, section 7). */
export function AgentHelpPage() {
  const { t } = useI18n();
  const line = agentConnectLine(window.location.origin);
  return (
    <>
      <PageHeader
        title={t('import.agentHelp.title')}
        lead={t('import.agentHelp.lead')}
        actions={
          <Link to="/settings/import" search={{ step: 'accounts' }} className="btn">
            {t('import.agentHelp.back')}
          </Link>
        }
      />
      <div className="stack" data-testid="import-agent-help">
        <section className="card stack" aria-labelledby="agent-help-connect">
          <h2 id="agent-help-connect" className="h3">
            {t('import.agentHelp.connect.title')}
          </h2>
          <p>{t('import.agentHelp.connect.lead')}</p>
          <CopyLine label={t('import.agentHelp.connect.label')} text={line} rows={3} testId="import-agent-command" />
          <p className="muted">{t('import.agentHelp.connect.note')}</p>
        </section>
        <section className="card stack" aria-labelledby="agent-help-ask">
          <h2 id="agent-help-ask" className="h3">
            {t('import.agentHelp.ask.title')}
          </h2>
          <p>{t('import.agentHelp.ask.lead')}</p>
          <CopyLine label={t('import.agentHelp.ask.label')} text={t('import.agentHelp.ask.request')} rows={3} testId="import-agent-request" />
        </section>
        <section className="card stack" aria-labelledby="agent-help-rules">
          <h2 id="agent-help-rules" className="h3">
            {t('import.agentHelp.rules.title')}
          </h2>
          <ul className="list">
            <li>{t('import.agentHelp.rules.proposes')}</li>
            <li>{t('import.agentHelp.rules.confirm')}</li>
            <li>{t('import.agentHelp.rules.sees')}</li>
            <li>{t('import.agentHelp.rules.log')}</li>
            <li>{t('import.agentHelp.rules.advisor')}</li>
          </ul>
        </section>
      </div>
    </>
  );
}
