import { useI18n } from '../../i18n';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { VehiclesEditor } from './VehiclesEditor';

/** Settings: the vehicles of the organization (ADR-0038, section 8). */
export function VehiclesPage() {
  const { t } = useI18n();
  return (
    <>
      <SettingsBreadcrumb current={t('vehicles.title')} />
      <PageHeader title={t('vehicles.title')} lead={t('vehicles.lead')} />
      <div className="stack">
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
