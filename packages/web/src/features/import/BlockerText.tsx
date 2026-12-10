import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { domainText, type Blocker } from './importModel';

/** The sentence for something that still stops the import (shared by the report and the start step). */
export function BlockerText({ blocker }: { blocker: Blocker }) {
  const i18n = useI18n();
  const { t } = i18n;
  switch (blocker.kind) {
    case 'plan': {
      const reason = blocker.code !== null ? domainText(i18n, blocker.code) : t(`import.report.waiting.${blocker.state === 'ready' ? 'failed' : blocker.state}`);
      return <>{t('import.run.blocker.plan', { reason })}</>;
    }
    case 'mapping':
      return <>{t('import.run.blocker.mapping', { name: t(`import.run.mapping.${blocker.mapping}`), state: t(`import.run.mapping.state.${blocker.state}`) })}</>;
    case 'undecided':
      return <>{t('import.run.blocker.undecided', { count: blocker.count })}</>;
    case 'foreignCurrency':
      return (
        <>
          {t('import.run.blocker.foreignCurrency')}{' '}
          <Link to="/settings/import" search={{ step: 'exceptions' }}>
            {t('import.run.blocker.foreignCurrency.link')}
          </Link>
        </>
      );
    case 'blocking':
      return <>{t('import.run.blocker.blocking')}</>;
    case 'taxYears':
      return (
        <>
          {t('import.run.blocker.taxYears', { years: blocker.years.join(', ') })}{' '}
          <Link to="/settings/import" search={{ step: 'start' }}>
            {t('import.run.blocker.taxYears.link')}
          </Link>
        </>
      );
    case 'running':
      return <>{t('import.run.blocker.running')}</>;
  }
}
