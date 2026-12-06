import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { PageHeader } from '../../ui/PageHeader';
import { VehiclesEditor } from './VehiclesEditor';

/** Settings: the vehicles of the organization (ADR-0038, section 8). */
export function VehiclesPage() {
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t('vehicles.title')} lead={t('vehicles.lead')} />
      <div className="stack">
        <p>
          <Link to="/settings">‹ {t('nav.settings')}</Link>
        </p>
        <section className="card stack" aria-labelledby="vehicles-list-title">
          <h2 id="vehicles-list-title" className="h3">
            {t('vehicles.list')}
          </h2>
          <VehiclesEditor />
        </section>
      </div>
    </>
  );
}
