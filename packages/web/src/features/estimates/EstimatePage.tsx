import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { ContactPicker } from '../contacts/ContactPicker';
import { EstimateEditor } from './EstimateEditor';
import { IssuedEstimate } from './IssuedEstimate';

/** A draft opens in the editor, anything else as the frozen estimate. The route decides by the status the server reports. */
export function EstimatePage({ estimateId }: { estimateId: string }) {
  const { t } = useI18n();
  const estimate = useQuery(commandQuery('estimate.get', { id: estimateId }, 0));
  if (estimate.isError) {
    return (
      <>
        <PageHeader title={t('estimate.view.title')} />
        <div className="stack">
          <ErrorNotice error={estimate.error} />
          <p>
            <Link to="/estimates">{t('estimate.back')}</Link>
          </p>
        </div>
      </>
    );
  }
  if (estimate.data === undefined) {
    return (
      <>
        <PageHeader title={t('estimate.view.title')} />
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      </>
    );
  }
  const document = estimate.data.document;
  return document.status === 'draft' ? <EstimateEditor key={document.id} doc={document} /> : <IssuedEstimate key={document.id} doc={document} deliveries={estimate.data.deliveries} />;
}

/** "Neues Angebot": choose the customer, and the draft exists. With a customer in the address it is created at once. */
export function NewEstimatePage({ contactId }: { contactId: string | undefined }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<string | null>(contactId ?? null);
  const started = useRef(false);
  const create = useMutation({
    mutationFn: (id: string) => callCommand('estimate.draft.create', { contactId: id }),
    onSuccess: (document) => navigate({ to: '/estimates/$estimateId', params: { estimateId: document.id }, replace: true }),
  });
  useEffect(() => {
    if (chosen !== null && !started.current) {
      started.current = true;
      create.mutate(chosen);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen]);
  return (
    <>
      <PageHeader title={t('estimates.new')} lead={t('estimates.new.lead')} actions={<Link to="/estimates" className="btn btn-sm">{t('estimate.back')}</Link>} />
      <div className="card stack" style={{ maxWidth: 'var(--measure)' }}>
        {create.error !== null ? (
          <>
            <ErrorNotice error={create.error} />
            <button
              type="button"
              className="btn"
              onClick={() => {
                started.current = false;
                create.reset();
                setChosen(null);
              }}
            >
              {t('estimates.new.again')}
            </button>
          </>
        ) : create.isPending ? (
          <p role="status">{t('estimates.new.creating')}</p>
        ) : (
          <ContactPicker value={chosen} onChange={(id) => setChosen(id)} />
        )}
      </div>
    </>
  );
}
