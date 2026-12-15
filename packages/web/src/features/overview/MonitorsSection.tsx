import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { meterPercent, overOnlyOneLimit, monitorValues, namesTaxProfile, showsMeter, sortMonitors, textKey, type Monitor } from './monitorModel';
import styles from './Overview.module.css';

/** A plain meter: a labelled bar that never goes past full. The state is also in words next to it; colour only supports. */
function Meter({ monitor, label }: { monitor: Monitor; label: string }) {
  const { t } = useI18n();
  const percent = meterPercent(monitor);
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={t('overview.monitors.meter', { label, percent })}
      className={styles['meter']}
      data-state={monitor.state}
    >
      <span className={styles['meterFill']} style={{ width: `${percent}%` }} />
    </div>
  );
}

function MonitorCard({ monitor }: { monitor: Monitor }) {
  const i18n = useI18n();
  const { t, money, date, locale } = i18n;
  const label = monitor.labels[locale] ?? monitor.labels['de-AT'] ?? monitor.labels['en'] ?? monitor.key;
  const messageKey = textKey(i18n, 'msg', monitor.messageKey);
  const consequence = monitor.consequence;
  const consequenceKey = consequence === null ? undefined : textKey(i18n, 'consequence', consequence.key);
  const unknowns = monitor.unknowns.map((code) => {
    const key = textKey(i18n, 'unknown', code);
    return { code, text: key === undefined ? t('overview.monitors.unknown.fallback') : t(key) };
  });
  const distance =
    monitor.distance > 0
      ? t('overview.monitors.distance.below', { distance: money(monitor.distance, monitor.currency) })
      : monitor.distance < 0
        ? t('overview.monitors.distance.above', { distance: money(-monitor.distance, monitor.currency) })
        : t('overview.monitors.distance.at');
  return (
    <li className={styles['monitor']} data-testid={`monitor-${monitor.key}`} data-state={monitor.state}>
      <div className={styles['monitorHead']}>
        <h3>{label}</h3>
        <span className={styles['monitorState']} data-state={monitor.state}>
          {t(`overview.monitors.state.${monitor.state}`)}
        </span>
      </div>
      <p className={styles['figure']}>
        <span className="num">{t('overview.monitors.figure', { amount: money(monitor.amount, monitor.currency), limit: money(monitor.limit, monitor.currency) })}</span>
        {!overOnlyOneLimit(monitor) && <span className="muted">{distance}</span>}
      </p>
      {showsMeter(monitor) && <Meter monitor={monitor} label={label} />}
      <p>{messageKey === undefined ? t('overview.monitors.fallback') : t(messageKey, monitorValues(i18n, monitor))}</p>
      {consequence !== null && (
        <div data-testid="monitor-consequence">
          <p className={styles['subhead']}>{t('overview.monitors.consequence')}</p>
          {consequenceKey !== undefined ? (
            <p>{t(consequenceKey, monitorValues(i18n, monitor, consequence.from))}</p>
          ) : (
            <p>{consequence.from === null ? t('overview.monitors.consequence.noDate') : t('overview.monitors.consequence.fromDate', { date: date(consequence.from, 'long') })}</p>
          )}
        </div>
      )}
      {(unknowns.length > 0 || monitor.sources.length > 0) && (
        <details className={styles['unknowns']}>
          <summary>{t('overview.monitors.unknowns')}</summary>
          {unknowns.length > 0 && (
            <ul>
              {unknowns.map((entry) => (
                <li key={entry.code}>{entry.text}</li>
              ))}
            </ul>
          )}
          {monitor.sources.length > 0 && (
            <div className="hint">
              <span className={styles['subhead']}>{monitor.sources.length === 1 ? t('overview.monitors.sources') : t('overview.monitors.sourcesMany')}</span>
              <ul className={styles['sources']}>
                {monitor.sources.map((source) => (
                  <li key={source.citation}>
                    {/^https?:\/\//u.test(source.url) ? (
                      <a href={source.url} target="_blank" rel="noreferrer noopener">
                        {source.citation}
                      </a>
                    ) : (
                      source.citation
                    )}{' '}
                    ({t('overview.monitors.sourceChecked', { date: date(source.checkedOn) })})
                  </li>
                ))}
              </ul>
            </div>
          )}
        </details>
      )}
    </li>
  );
}

/**
 * "Grenzen im Blick" (ADR-0051 slice 4): the limits of the law that a person approaches without a notice from anyone. Each card comes from one
 * monitor of the country module: its figure, the limit, the state in words and a mark, one sentence, what follows and what the figure does not
 * know. Nothing is changed from here. Not shown without monitors.
 */
export function MonitorsSection({ monitors }: { monitors: Monitor[] | null | undefined }) {
  const { t } = useI18n();
  if (monitors === null || monitors === undefined || monitors.length === 0) return null;
  const sorted = sortMonitors(monitors);
  return (
    <section aria-labelledby="overview-monitors" className="stack-sm" data-testid="overview-monitors">
      <h2 id="overview-monitors">{t('overview.monitors.title')}</h2>
      <Alert kind="info" live={false}>
        {t('overview.monitors.note')}
      </Alert>
      <ul className={styles['monitors']} aria-label={t('overview.monitors.list')}>
        {sorted.map((monitor) => (
          <MonitorCard key={monitor.key} monitor={monitor} />
        ))}
      </ul>
      {sorted.some(namesTaxProfile) && <p className="hint">{t('overview.monitors.taxProfile')}</p>}
    </section>
  );
}
