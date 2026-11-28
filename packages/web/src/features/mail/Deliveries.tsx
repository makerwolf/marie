import type { CommandOutput } from '../../api/client';
import { useI18n } from '../../i18n';
import { useActorLabel } from '../invoices/reopen';

type Delivery = CommandOutput<'estimate.get'>['deliveries'][number];

/** "Versand": the e-mails sent with a document, newest first. */
export function Deliveries({ deliveries, showRevision }: { deliveries: readonly Delivery[] | undefined; showRevision: boolean }) {
  const { t, dateTime } = useI18n();
  const actor = useActorLabel();
  const list = deliveries ?? [];
  return (
    <section className="card stack" aria-labelledby="deliveries-title">
      <h2 id="deliveries-title" className="h3">
        {t('deliveries.title')}
      </h2>
      {list.length === 0 ? (
        <p className="muted" data-testid="deliveries-none">
          {t('deliveries.none')}
        </p>
      ) : (
        <div className="table-wrap" role="region" tabIndex={0} aria-label={t('deliveries.title')}>
          <table data-testid="deliveries">
            <thead>
              <tr>
                <th scope="col">{t('deliveries.col.sent')}</th>
                <th scope="col">{t('deliveries.col.to')}</th>
                <th scope="col">{t('deliveries.col.subject')}</th>
                {showRevision && <th scope="col">{t('deliveries.col.revision')}</th>}
                <th scope="col">{t('deliveries.col.by')}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((delivery) => (
                <tr key={delivery.id}>
                  <td>{dateTime(delivery.sentAt)}</td>
                  <td>
                    {delivery.to.join(', ')}
                    {delivery.cc.length > 0 && <small className="muted" style={{ display: 'block' }}>{t('deliveries.cc', { list: delivery.cc.join(', ') })}</small>}
                  </td>
                  <td>{delivery.subject}</td>
                  {showRevision && <td>{delivery.revision}</td>}
                  <td>{actor(delivery.actor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
