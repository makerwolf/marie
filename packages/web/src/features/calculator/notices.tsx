import { Link } from '@tanstack/react-router';
import { useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { networkOfAddress, parseBaseUrl } from '../extraction/extractionSetupModel';
import type { Kind, Setting } from './model';

/** "Names of the items, your rules": what goes along with a text. */
export function useKindsText(): (kinds: readonly Kind[]) => string {
  const { t } = useI18n();
  return (kinds) => kinds.map((kind) => t(`calc.kind.${kind}`)).join(', ');
}

/** Before a text is sent: where it goes and what goes along (ADR-0079 section 6). */
export function WhereItGoes({ setting }: { setting: Setting }) {
  const { t } = useI18n();
  const kindsText = useKindsText();
  const model = setting.model ?? '';
  const host = setting.url === null ? '' : (parseBaseUrl(setting.url)?.host ?? '');
  const where = setting.publicHost ? t('calc.where.public', { host }) : setting.onThisMachine || (setting.url !== null && networkOfAddress(setting.url) === 'loopback') ? t('calc.where.here', { model }) : t('calc.where.network', { model });
  return (
    <div className="stack-sm" data-testid="calc-where">
      {setting.publicHost ? (
        <Alert kind="info" live={false}>
          <span>{where}</span>
        </Alert>
      ) : (
        <p className="muted">{where}</p>
      )}
      <p className="hint">{setting.send.length === 0 ? t('calc.where.seesNothing') : t('calc.where.sees', { kinds: kindsText(setting.send) })}</p>
      {setting.measured !== null && setting.measured !== 'passed' && <p className="hint">{t(`calcSetup.measured.${setting.measured}`)}</p>}
    </div>
  );
}

/** Why no model is asked, and the way to change it for the one who can. */
export function NotAskedNotice({ reason }: { reason: NonNullable<Setting['notAsked']> }) {
  const { t } = useI18n();
  const owner = useSession().organization.role === 'owner';
  return (
    <Alert kind="info" live={false}>
      <span data-testid="calc-not-asked" data-reason={reason}>
        {t(`calc.notAsked.${reason}`)} {owner ? <Link to="/settings/calculator">{t('calc.toSettings')}</Link> : t('calc.notAsked.owner')}
      </span>
    </Alert>
  );
}
