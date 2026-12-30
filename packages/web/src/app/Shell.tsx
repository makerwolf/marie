import { Link, Outlet, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { authApi, type Role } from '../api/auth';
import { commandQuery, useSession, useSessionUpdater } from '../api/hooks';
import { pendingListQuery } from '../api/pending';
import { useI18n } from '../i18n';
import { INQUIRY_COUNTS_POLL_MS } from '../features/inquiries/inquiryModel';
import { Icon } from '../ui/Icon';
import { Mark } from '../ui/Mark';
import { Popover } from '../ui/Popover';
import { SetupNotice } from '../features/start/SetupNotice';
import { CommandPalette } from './CommandPalette';
import { useCalculatorOffered } from '../features/calculator/model';
import { navItemsFor, type NavItem } from './nav';
import { PaletteProvider, usePalette, usePaletteItems, type PaletteItem } from './palette';
import styles from './Shell.module.css';
import { ShortcutsHelp, isMac, useGlobalShortcuts } from './shortcuts';
import { useTheme, type ThemeChoice } from './theme';
import { useThemeSync } from './themeSync';

function RoleBadge({ role }: { role: Role }) {
  const { t } = useI18n();
  if (role === 'advisor_reads') return <span className={styles['badge']}>{t('shell.role.readonly')}</span>;
  if (role === 'advisor_books') return <span className={styles['badge']}>{t('shell.role.advisorBooks')}</span>;
  return null;
}

function OrganizationSwitcher() {
  const { t } = useI18n();
  const session = useSession();
  const updater = useSessionUpdater();
  const navigate = useNavigate();
  const mutation = useMutation({
    mutationFn: (organizationId: string) => authApi.switchOrganization(organizationId),
    onSuccess: async (next) => {
      updater.set(next);
      await navigate({ to: '/' });
    },
  });
  const current = session.organization;
  if (session.organizations.length < 2) {
    return (
      <p className={styles['org']}>
        <Icon name="building" />
        <span>{current.name}</span>
      </p>
    );
  }
  return (
    <Popover
      align="start"
      label={t('shell.org.switch', { name: current.name })}
      button={
        <>
          <Icon name="building" />
          <span className={styles['orgName']}>{current.name}</span>
          <Icon name="chevronDown" size={16} />
        </>
      }
    >
      {(close) => (
        <div role="group" aria-label={t('shell.org.list')}>
          {session.organizations.map((organization) => (
            <button
              key={organization.id}
              type="button"
              className="menu-item"
              aria-current={organization.id === current.id}
              onClick={() => {
                close();
                if (organization.id !== current.id) mutation.mutate(organization.id);
              }}
            >
              <span>{organization.name}</span>
            </button>
          ))}
        </div>
      )}
    </Popover>
  );
}

function UserMenu({ onShortcuts }: { onShortcuts: () => void }) {
  const { t } = useI18n();
  const session = useSession();
  const updater = useSessionUpdater();
  const navigate = useNavigate();
  const { choice, setChoice } = useTheme();
  const { locale, setLocale } = useI18n();
  const signOut = useMutation({
    mutationFn: () => authApi.signOut(),
    // A sign-out that fails on the network still ends the page's session view: the cookie is HttpOnly, the server decides.
    onSettled: async () => {
      updater.clear();
      await navigate({ to: '/sign-in' });
    },
  });
  const nextTheme: Record<ThemeChoice, ThemeChoice> = { system: 'light', light: 'dark', dark: 'system' };
  const themeLabel: Record<ThemeChoice, string> = { system: t('prefs.theme.system'), light: t('prefs.theme.light'), dark: t('prefs.theme.dark') };
  return (
    <Popover
      label={t('shell.user.menu', { name: session.user.displayName })}
      button={
        <>
          <Icon name="user" />
          <span className={styles['userName']}>{session.user.displayName}</span>
          <Icon name="chevronDown" size={16} />
        </>
      }
    >
      {(close) => (
        <>
          <p className="menu-heading">
            <strong>{session.user.displayName}</strong>
            <br />
            {session.user.email}
          </p>
          <hr className="menu-rule" />
          <Link to="/settings" className="menu-item" onClick={close}>
            <Icon name="settings" />
            {t('nav.settings')}
          </Link>
          <button type="button" className="menu-item" onClick={() => setChoice(nextTheme[choice])}>
            <Icon name={choice === 'dark' ? 'moon' : 'sun'} />
            {t('shell.theme.cycle', { current: themeLabel[choice] })}
          </button>
          <button type="button" className="menu-item" onClick={() => setLocale(locale === 'en' ? 'de-AT' : 'en')}>
            <Icon name="globe" />
            {locale === 'en' ? 'Deutsch' : 'English'}
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              close();
              onShortcuts();
            }}
          >
            <Icon name="keyboard" />
            {t('shortcuts.title')}
          </button>
          <hr className="menu-rule" />
          <button type="button" className="menu-item" onClick={() => signOut.mutate()}>
            <Icon name="signOut" />
            {t('shell.signOut')}
          </button>
        </>
      )}
    </Popover>
  );
}

/** The number of open approvals, asked again every 30 seconds while the window is in front and whenever it gets focus. */
function ApprovalsBadge() {
  const { t } = useI18n();
  const { data } = useQuery(pendingListQuery);
  const count = data?.pendingActions.length ?? 0;
  if (count === 0) return null;
  return (
    <span className={styles['count']} role="status" data-testid="approvals-badge">
      <span aria-hidden="true">{count > 99 ? '99+' : count}</span>
      <span className="visually-hidden">{t('approvals.badge', { count })}</span>
    </span>
  );
}

/** The number of inquiries with posts the person has not seen, asked again every minute while the window is in front. Only drawn for who may read inquiries. */
function InquiriesBadge() {
  const { t } = useI18n();
  const { data } = useQuery({ ...commandQuery('inquiry.counts', {}, 10_000), refetchInterval: INQUIRY_COUNTS_POLL_MS });
  const count = data?.unreadInquiries ?? 0;
  if (count === 0) return null;
  return (
    <span className={styles['count']} role="status" data-testid="inquiries-badge">
      <span aria-hidden="true">{count > 99 ? '99+' : count}</span>
      <span className="visually-hidden">{t('inq.badge', { count })}</span>
    </span>
  );
}

function ShellFrame() {
  const { t } = useI18n();
  const session = useSession();
  const navigate = useNavigate();
  const palette = usePalette();
  useThemeSync();
  const [helpOpen, setHelpOpen] = useState(false);
  const calculatorOffered = useCalculatorOffered();
  const items = useMemo(() => navItemsFor(session.organization.role, session.scopes).filter((item) => item.id !== 'calculator' || calculatorOffered), [session.organization.role, session.scopes, calculatorOffered]);

  const go = useCallback((item: NavItem) => void navigate({ to: item.to }), [navigate]);
  const openPalette = useCallback(() => palette.setOpen(true), [palette]);
  const openHelp = useCallback(() => setHelpOpen(true), []);
  useGlobalShortcuts({ openPalette, openHelp, go, items });

  const { setChoice, choice } = useTheme();
  const i18n = useI18n();
  const paletteItems = useMemo<readonly PaletteItem[]>(
    () => [
      ...items.map((item): PaletteItem => ({ id: `nav:${item.id}`, group: 'navigate', label: t(item.label), hint: `g ${item.chord.toUpperCase()}`, keywords: `${item.id} ${item.to.slice(1)}`, run: () => go(item) })),
      ...(session.scopes.includes('estimates:write') ? [{ id: 'action:new-estimate', group: 'action' as const, label: t('palette.action.newEstimate'), keywords: 'estimate quote offer angebot neu new', run: () => void navigate({ to: '/estimates/new' }) }] : []),
      ...(calculatorOffered && session.scopes.includes('estimates:write') ? [{ id: 'action:new-calculation', group: 'action' as const, label: t('palette.action.newCalculation'), keywords: 'kalkulator kalkulation calculator projekt project ansagen tell angebot estimate', run: () => void navigate({ to: '/calculator' }) }] : []),
      ...(session.scopes.includes('bank:read')
        ? [
            { id: 'action:bank-open', group: 'action' as const, label: t('palette.action.bankOpen'), keywords: 'bank konto bewegungen offen transactions open kontoauszug', run: () => void navigate({ to: '/bank' }) },
            { id: 'action:bank-accounts', group: 'action' as const, label: t('palette.action.bankAccounts'), keywords: 'bank konto accounts bankkonten iban', run: () => void navigate({ to: '/settings/bank-accounts' }) },
            { id: 'action:opening-balances', group: 'action' as const, label: t('palette.action.openingBalances'), keywords: 'eröffnungssalden eroeffnungssalden opening balances kassa cash startsaldo kontostand', run: () => void navigate({ to: '/settings/opening-balances' }) },
            ...(session.scopes.includes('bank:write')
              ? [{ id: 'action:bank-upload', group: 'action' as const, label: t('palette.action.bankUpload'), keywords: 'bank kontoauszug hochladen upload statement camt csv import', run: () => void navigate({ to: '/bank', search: { upload: true as const } }) }]
              : []),
          ]
        : []),
      ...(session.scopes.includes('ledger:read') ? [{ id: 'action:categories', group: 'action' as const, label: t('palette.action.categories'), keywords: 'kategorien categories privatanteil private share vorgabe jahresabschluss ausgaben expense', run: () => void navigate({ to: '/settings/categories' }) }] : []),
      { id: 'action:own-account', group: 'action' as const, label: t('palette.action.account'), keywords: 'profil profile konto account name email rolle role', run: () => void navigate({ to: '/settings/account' }) },
      { id: 'action:own-appearance', group: 'action' as const, label: t('palette.action.appearance'), keywords: 'erscheinungsbild appearance sprache language dark light dunkel hell farbschema colour theme', run: () => void navigate({ to: '/settings/appearance' }) },
      { id: 'action:own-security', group: 'action' as const, label: t('palette.action.security'), keywords: 'passwort password authenticator totp wiederherstellungscodes recovery codes sicherheit security anmeldung sign-in', run: () => void navigate({ to: '/settings/security' }) },
      { id: 'action:own-sessions', group: 'action' as const, label: t('palette.action.sessions'), keywords: 'sitzungen sessions geräte devices abmelden sign out angemeldet bleiben remember', run: () => void navigate({ to: '/settings/sessions' }) },
      { id: 'action:theme', group: 'action', label: t('palette.action.theme'), keywords: 'theme dark light dunkel hell design', run: () => setChoice(choice === 'dark' ? 'light' : 'dark') },
      { id: 'action:language', group: 'action', label: t('palette.action.language'), keywords: 'language english deutsch sprache', run: () => i18n.setLocale(i18n.locale === 'en' ? 'de-AT' : 'en') },
      { id: 'action:shortcuts', group: 'action', label: t('shortcuts.title'), keywords: 'keyboard help tastatur hilfe', hint: '?', run: openHelp },
    ],
    // `t` changes with the locale; `choice` with the theme.
    [items, t, go, setChoice, choice, i18n, openHelp, session.scopes, navigate, calculatorOffered],
  );
  usePaletteItems('shell', paletteItems);

  return (
    <div className={styles['shell']}>
      <a className="skip-link" href="#main">
        {t('shell.skip')}
      </a>
      <aside className={styles['side']}>
        <div className={styles['brand']}>
          <Mark />
          <span>MARIE</span>
        </div>
        <nav aria-label={t('shell.nav')} className={styles['nav']}>
          <ul>
            {items.map((item, index) => (
              <li key={item.id} className={index > 0 && items[index - 1]?.group !== item.group ? styles['groupStart'] : undefined}>
                <Link to={item.to} activeOptions={{ exact: item.to === '/', includeSearch: false }} className={styles['link']} activeProps={{ className: `${styles['link']} ${styles['active']}` }}>
                  <Icon name={item.icon} />
                  <span>{t(item.label)}</span>
                  {item.id === 'approvals' && <ApprovalsBadge />}
                  {item.id === 'inquiries' && <InquiriesBadge />}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <p className={styles['hintline']}>
          <button type="button" className="btn btn-quiet btn-sm" onClick={openPalette}>
            <Icon name="search" size={16} />
            <span>{t('palette.open')}</span>
            <kbd>{isMac() ? '⌘K' : 'Ctrl K'}</kbd>
          </button>
        </p>
      </aside>
      <header className={styles['top']}>
        <div className={styles['topLeft']}>
          <span className={styles['mobileMark']}>
            <Mark size={28} />
          </span>
          <OrganizationSwitcher />
          <RoleBadge role={session.organization.role} />
        </div>
        <div className={styles['topRight']}>
          <button type="button" className={`btn btn-quiet ${styles['paletteButton']}`} onClick={openPalette} aria-label={t('palette.open')}>
            <Icon name="search" />
          </button>
          <UserMenu onShortcuts={openHelp} />
        </div>
      </header>
      <main id="main" className={styles['main']} tabIndex={-1}>
        <SetupNotice />
        <Outlet />
      </main>
      <CommandPalette />
      <ShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} items={items} />
    </div>
  );
}

/** The frame of every screen behind the sign-in: navigation, organization, user menu, command palette, shortcuts. */
export function Shell() {
  return (
    <PaletteProvider>
      <ShellFrame />
    </PaletteProvider>
  );
}
