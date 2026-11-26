import { Link } from '@tanstack/react-router';
import type { MessageKey } from '../../i18n';
import { useI18n } from '../../i18n';
import { PageHeader } from '../../ui/PageHeader';

/**
 * An area that is planned and not built yet. It says what will be here and when (which step), and where to work
 * meanwhile. Honest, not hidden: people see the shape of the product from the first day.
 */
export function ComingNext({ title, what, step }: { title: MessageKey; what: MessageKey; step: MessageKey }) {
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t(title)} />
      <section className="card stack" aria-labelledby="coming-title" data-testid="coming-next">
        <h2 id="coming-title" className="h3">
          {t('coming.title')}
        </h2>
        <p>{t(what)}</p>
        <p className="muted">{t(step)}</p>
        <p>
          <Link to="/journal" className="btn">
            {t('coming.journal')}
          </Link>
        </p>
      </section>
    </>
  );
}
