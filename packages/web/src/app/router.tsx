import { type QueryClient } from '@tanstack/react-query';
import {
  Link,
  Outlet,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
  useNavigate,
  useRouter,
  type RouterHistory,
} from '@tanstack/react-router';
import { useCallback } from 'react';
import { setupApi, type SessionView } from '../api/auth';
import { ApiError } from '../api/errors';
import { commandQuery, sessionQuery, useSessionUpdater } from '../api/hooks';
import { AgentsPage } from '../features/agents/AgentsPage';
import { ContactsPage, NewContactPage } from '../features/contacts/ContactsPage';
import { contactSort } from '../features/contacts/contactSort';
import { estimateSort } from '../features/estimates/estimateSort';
import { invoiceSort } from '../features/invoices/invoiceSort';
import { journalSort } from '../features/journal/journalSort';
import type { SortDirection } from '../lib/listSort';
import { useSortNavigation } from '../lib/useSortNavigation';
import { ItemsPage, NewItemPage } from '../features/items/ItemsPage';
import { ESTIMATE_FILTER_OPTIONS, EstimateList, isEstimateTab, type EstimateTab } from '../features/estimates/EstimateList';
import { INVOICE_FILTER_OPTIONS, InvoiceList, isInvoiceKind, isInvoiceTab, type InvoiceKindFilter, type InvoiceTab } from '../features/invoices/InvoiceList';
import type { ApprovalsTab } from '../features/approvals/ApprovalsPage';
import type { InquiryFilter } from '../features/inquiries/InquiriesPage';
import { INQUIRY_FILTER_OPTIONS } from '../features/inquiries/inquiryModel';
import { InvitationPage } from '../features/auth/InvitationPage';
import { SetupPage } from '../features/auth/Setup';
import { RESTORE_JOB_STORAGE } from '../features/settings/backupModel';
import { SignInPage } from '../features/auth/SignIn';
import { ASSET_FILTER_OPTIONS } from '../features/assets/assetModel';
import { ACCESS_LOG_FILTER_OPTIONS } from '../features/settings/accessLogModel';
import { PRIVATE_FILTER_OPTIONS } from '../features/private/privateModel';
import { CloseYearPage } from '../features/yearEnd/CloseYear';
import { YearEndReport } from '../features/yearEnd/YearEndReport';
import { defaultReportYear } from '../features/yearEnd/yearEndModel';
import { JOURNAL_FILTER_OPTIONS } from '../features/journal/journalFilters';
import { isImportStep, type ImportStep } from '../features/import/importModel';
import { OverviewPage } from '../features/overview/OverviewPage';
import { parseOverviewSearch, type OverviewSearch } from '../features/overview/moneyFlowModel';
import { BANK_FILTER_OPTIONS, isBankView, isTxFilter, type BankView, type TxFilter } from '../features/bank/bankModel';
import { isKeyBackTarget, type KeyBackTarget } from '../features/bank/connectionModel';
import { isReceiptTab, RECEIPT_FILTER_OPTIONS, SEARCH_MAX, type ReceiptTab } from '../features/receipts/receiptModel';
import { listFiltersToSearch, parseListFilters, type ListFilterSearch } from '../features/filters/listFilters';
import { ReceiptList } from '../features/receipts/ReceiptList';
import { bankSortToSearch, parseBankSort, type BankSortDirection } from '../features/bank/bankSort';
import { parseReceiptSort, receiptSortToSearch, type ReceiptSortDirection, type ReceiptSortKey } from '../features/receipts/receiptSort';
import { VatOverview } from '../features/vat/VatOverview';
import { VatPeriod } from '../features/vat/VatPeriod';
import { ZmOverview } from '../features/vat/ZmOverview';
import { ZmPeriod } from '../features/vat/ZmPeriod';
import { OrganizationStartPage } from '../features/start/OrganizationStart';
import { startLaterIsSet } from '../features/start/startLater';
import { useFilterNavigation } from '../features/filters/navigateFilters';
import { useI18n } from '../i18n';
import { ErrorNotice } from '../ui/Alert';
import { PageHeader } from '../ui/PageHeader';
import { Shell } from './Shell';

export interface RouterContext {
  readonly queryClient: QueryClient;
}

/** Only a path inside this app is a valid place to return to after signing in: never another site, never a sign-in page again. */
export function safeRedirect(target: string | undefined): string {
  if (target === undefined || !target.startsWith('/') || target.startsWith('//') || target.startsWith('/\\')) return '/';
  if (/^\/(sign-in|setup)(\/|\?|#|$)/u.test(target)) return '/';
  return target;
}

async function loadSession(queryClient: QueryClient): Promise<SessionView | undefined> {
  try {
    return await queryClient.ensureQueryData(sessionQuery);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return undefined;
    throw error;
  }
}

/** Does a tax profile exist? Asked again after five minutes at the latest; every change of the profile refreshes it. */
async function hasTaxProfile(queryClient: QueryClient): Promise<boolean> {
  const { periods } = await queryClient.fetchQuery(commandQuery('tax_profile.list', {}, 5 * 60_000));
  return periods.length > 0;
}

/**
 * Is the person sent to the first question (ADR-0033, section 1)? Only people who may change the books, only while no tax profile
 * exists, not after the answer "sevdesk" (the import brings the start date), and not after "decide later" in this browser session.
 */
async function needsOrganizationStart(queryClient: QueryClient, session: SessionView): Promise<boolean> {
  // An advisor who books holds `ledger:write` but not `setup:write`: the first question is the owner's, the page would only refuse.
  if (!session.scopes.includes('ledger:write') || !session.scopes.includes('setup:write')) return false;
  if (await hasTaxProfile(queryClient)) return false;
  if (startLaterIsSet(session.organization.id)) return false;
  const setup = await queryClient.fetchQuery(commandQuery('setup.get', {}, 0));
  return setup.origin !== 'sevdesk';
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => <Outlet />,
  notFoundComponent: NotFound,
  errorComponent: ({ error, reset }) => <RouteError error={error} reset={reset} />,
});

function RouteError({ error, reset }: { error: unknown; reset: () => void }) {
  const { t } = useI18n();
  return (
    <main id="main" className="stack route-error">
      <PageHeader title={t('error.page.title')} />
      <ErrorNotice error={error} />
      <div>
        <button type="button" className="btn" onClick={reset}>
          {t('error.page.retry')}
        </button>
      </div>
    </main>
  );
}

function Loading() {
  const { t } = useI18n();
  return (
    <p role="status" className="muted">
      {t('common.loading')}
    </p>
  );
}

function NotFound() {
  const { t } = useI18n();
  return (
    <div className="stack">
      <PageHeader title={t('notFound.title')} lead={t('notFound.lead')} />
      <p>
        <Link to="/journal" className="btn">
          {t('coming.journal')}
        </Link>
      </p>
    </div>
  );
}

// --- outside the shell ---------------------------------------------------------------------------------------------

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sign-in',
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => (typeof search['redirect'] === 'string' ? { redirect: search['redirect'] } : {}),
  beforeLoad: async ({ context, search }) => {
    const session = await loadSession(context.queryClient);
    if (session !== undefined) throw redirect({ to: safeRedirect(search.redirect) });
    const setup = await setupApi.status();
    if (setup.needed) throw redirect({ to: '/setup' });
  },
  component: function SignInRoute() {
    const { redirect: target } = signInRoute.useSearch();
    const updater = useSessionUpdater();
    const navigate = useNavigate();
    return (
      <SignInPage
        onSignedIn={(session) => {
          updater.set(session);
          void navigate({ to: safeRedirect(target) });
        }}
      />
    );
  },
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  beforeLoad: async () => {
    // A restore that was started in this tab: its progress is shown whatever the server answers meanwhile (503 while it swaps
    // the database; once it is done the installation is no longer "in setup", and the progress says so).
    const resumeJobId = window.sessionStorage.getItem(RESTORE_JOB_STORAGE) ?? undefined;
    if (resumeJobId !== undefined) return { stage: 'none' as const, restore: 'available' as const, resumeJobId };
    const status = await setupApi.status();
    if (!status.needed) throw redirect({ to: '/sign-in' });
    return { stage: status.stage, restore: status.restore ?? ('none' as const), resumeJobId: undefined };
  },
  component: function SetupRoute() {
    const { stage, restore, resumeJobId } = setupRoute.useRouteContext();
    const currentRouter = useRouter();
    const refreshSetup = useCallback(() => void currentRouter.invalidate(), [currentRouter]);
    const updater = useSessionUpdater();
    const navigate = useNavigate();
    return (
      <SetupPage
        stage={stage}
        restore={restore}
        resumeJobId={resumeJobId}
        onRestoreLeft={refreshSetup}
        onSignedIn={(session) => {
          updater.set(session);
          void navigate({ to: '/start' });
        }}
      />
    );
  },
});

/** The link of an invitation (ADR-0048): no session needed; the page says who invites and takes the person in. */
const invitationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invitation/$token',
  component: function InvitationRoute() {
    const { token } = invitationRoute.useParams();
    return <InvitationPage token={token} />;
  },
});

const startRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/start',
  beforeLoad: async ({ context, location }) => {
    const session = await loadSession(context.queryClient);
    if (session === undefined) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    // The question stays reachable while no tax profile exists, so the answer can be changed; only people who may write answer it.
    if (!session.scopes.includes('ledger:write') || !session.scopes.includes('setup:write') || (await hasTaxProfile(context.queryClient))) throw redirect({ to: '/' });
  },
  component: function StartRoute() {
    const navigate = useNavigate();
    return <OrganizationStartPage onDone={() => void navigate({ to: '/' })} onSevdesk={() => void navigate({ to: '/settings/import' })} onLater={() => void navigate({ to: '/' })} />;
  },
});

// --- behind the sign-in, inside the shell ----------------------------------------------------------------------------

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: async ({ context, location }) => {
    const session = await loadSession(context.queryClient);
    if (session === undefined) {
      const setup = await setupApi.status();
      if (setup.needed) throw redirect({ to: '/setup' });
      throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    }
    if (await needsOrganizationStart(context.queryClient, session)) throw redirect({ to: '/start' });
  },
  component: Shell,
  notFoundComponent: NotFound,
});

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/',
  validateSearch: (search: Record<string, unknown>): OverviewSearch => parseOverviewSearch(search),
  component: function OverviewRoute() {
    return <OverviewPage search={indexRoute.useSearch()} />;
  },
});

const receiptsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'receipts',
  // The filters of the list (ADR-0053) stand next to the tab: period, date, direction (`dir`), amount, `missing`. The direction
  // was `direction` before the bar; an old link with it still works.
  validateSearch: (search: Record<string, unknown>): { status?: ReceiptTab; q?: string; sort?: ReceiptSortKey; order?: ReceiptSortDirection } & ListFilterSearch => ({
    ...(isReceiptTab(search['status']) && { status: search['status'] }),
    ...(typeof search['q'] === 'string' && search['q'].trim() !== '' && { q: search['q'].slice(0, SEARCH_MAX) }),
    ...receiptSortToSearch(parseReceiptSort(search)),
    ...listFiltersToSearch(parseListFilters({ ...search, dir: search['dir'] ?? search['direction'] }, RECEIPT_FILTER_OPTIONS), RECEIPT_FILTER_OPTIONS),
  }),
  component: function ReceiptsRoute() {
    const search = receiptsRoute.useSearch();
    return <ReceiptList status={search.status ?? 'inbox'} search={search.q ?? ''} filters={parseListFilters(search, RECEIPT_FILTER_OPTIONS)} sort={parseReceiptSort(search)} />;
  },
});
const ApprovalsPage = lazyRouteComponent(() => import('../features/approvals/ApprovalsPage'), 'ApprovalsPage');
const SeriesPage = lazyRouteComponent(() => import('../features/receipts/SeriesPage'), 'SeriesPage');
const SeriesList = lazyRouteComponent(() => import('../features/receipts/SeriesPage'), 'SeriesList');
const NewSeriesPage = lazyRouteComponent(() => import('../features/receipts/NewSeriesPage'), 'NewSeriesPage');
const ReviewPage = lazyRouteComponent(() => import('../features/receipts/ReviewPage'), 'ReviewPage');
const SettingsPage = lazyRouteComponent(() => import('../features/settings/Settings'), 'SettingsPage');
const AccountPage = lazyRouteComponent(() => import('../features/settings/AccountPage'), 'AccountPage');
const AppearancePage = lazyRouteComponent(() => import('../features/settings/AppearancePage'), 'AppearancePage');
const SecurityPage = lazyRouteComponent(() => import('../features/settings/SecurityPage'), 'SecurityPage');
const SessionsPage = lazyRouteComponent(() => import('../features/settings/SessionsPage'), 'SessionsPage');
const AccessLogPage = lazyRouteComponent(() => import('../features/settings/AccessLogPage'), 'AccessLogPage');
const MembersPage = lazyRouteComponent(() => import('../features/members/MembersPage'), 'MembersPage');
const MemberActivityPage = lazyRouteComponent(() => import('../features/members/MemberActivityPage'), 'MemberActivityPage');
const HandoverPage = lazyRouteComponent(() => import('../features/handover/HandoverPage'), 'HandoverPage');
const BookingFilePage = lazyRouteComponent(() => import('../features/bookingFile/BookingFilePage'), 'BookingFilePage');
const ExtractionPage = lazyRouteComponent(() => import('../features/extraction/ExtractionPage'), 'ExtractionPage');
const CalculatorPage = lazyRouteComponent(() => import('../features/calculator/CalculatorPage'), 'CalculatorPage');
const CalculationPage = lazyRouteComponent(() => import('../features/calculator/CalculationPage'), 'CalculationPage');
const CalculatorSettingsPage = lazyRouteComponent(() => import('../features/calculator/CalculatorSettingsPage'), 'CalculatorSettingsPage');
const BackupPage = lazyRouteComponent(() => import('../features/settings/BackupPage'), 'BackupPage');
const UpdatePage = lazyRouteComponent(() => import('../features/settings/UpdatePage'), 'UpdatePage');
const InvoicePage = lazyRouteComponent(() => import('../features/invoices/InvoicePage'), 'InvoicePage');
const ArchivedInvoicePage = lazyRouteComponent(() => import('../features/invoices/ArchivedInvoicePage'), 'ArchivedInvoicePage');
const NewInvoicePage = lazyRouteComponent(() => import('../features/invoices/InvoicePage'), 'NewInvoicePage');
const EstimatePage = lazyRouteComponent(() => import('../features/estimates/EstimatePage'), 'EstimatePage');
const NewEstimatePage = lazyRouteComponent(() => import('../features/estimates/EstimatePage'), 'NewEstimatePage');
const ItemPage = lazyRouteComponent(() => import('../features/items/ItemPage'), 'ItemPage');
const ContactPage = lazyRouteComponent(() => import('../features/contacts/ContactPage'), 'ContactPage');
const VehiclesPage = lazyRouteComponent(() => import('../features/vehicles/VehiclesPage'), 'VehiclesPage');
const CategoriesPage = lazyRouteComponent(() => import('../features/categories/CategoriesPage'), 'CategoriesPage');
const OpeningBalancesPage = lazyRouteComponent(() => import('../features/settings/OpeningBalancesPage'), 'OpeningBalancesPage');
const MailSettingsPage = lazyRouteComponent(() => import('../features/mail/MailSettingsPage'), 'MailSettingsPage');
const CompanyPage = lazyRouteComponent(() => import('../features/company/CompanyPage'), 'CompanyPage');
const LayoutsPage = lazyRouteComponent(() => import('../features/layouts/LayoutsPage'), 'LayoutsPage');
const LayoutEditorPage = lazyRouteComponent(() => import('../features/layouts/LayoutEditorPage'), 'LayoutEditorPage');
const BankPage = lazyRouteComponent(() => import('../features/bank/BankPage'), 'BankPage');
const BankFetchKeyPage = lazyRouteComponent(() => import('../features/bank/BankFetchKeyPage'), 'BankFetchKeyPage');
const BankAccountsPage =lazyRouteComponent(() => import('../features/bank/BankAccountsPage'), 'BankAccountsPage');
const BankConnectionReturn = lazyRouteComponent(() => import('../features/bank/BankConnectionReturn'), 'BankConnectionReturn');
const invoicesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'invoices',
  validateSearch: (search: Record<string, unknown>): { tab?: InvoiceTab; q?: string; kind?: InvoiceKindFilter; sort?: string; order?: SortDirection } & ListFilterSearch => ({
    ...invoiceSort.toSearch(invoiceSort.parse(search)),
    ...(isInvoiceTab(search['tab']) && search['tab'] !== 'issued' && { tab: search['tab'] }),
    ...(isInvoiceKind(search['kind']) && { kind: search['kind'] }),
    ...(typeof search['q'] === 'string' && search['q'] !== '' && { q: search['q'] }),
    ...listFiltersToSearch(parseListFilters(search, INVOICE_FILTER_OPTIONS), INVOICE_FILTER_OPTIONS),
  }),
  component: function InvoicesRoute() {
    const search = invoicesRoute.useSearch();
    return <InvoiceList tab={search.tab ?? 'issued'} search={search.q ?? ''} kind={search.kind} filters={parseListFilters(search, INVOICE_FILTER_OPTIONS)} sort={invoiceSort.parse({ ...search })} />;
  },
});
const newInvoiceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'invoices/new',
  validateSearch: (search: Record<string, unknown>): { contactId?: string } => (typeof search['contactId'] === 'string' ? { contactId: search['contactId'] } : {}),
  component: function NewInvoiceRoute() {
    const { contactId } = newInvoiceRoute.useSearch();
    return <NewInvoicePage contactId={contactId} />;
  },
});
const invoiceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'invoices/$invoiceId',
  // The bank transaction a customer credit comes from (ADR-0047, section 4): the page reminds of matching its rest.
  validateSearch: (search: Record<string, unknown>): { fromTx?: string } => (typeof search['fromTx'] === 'string' && search['fromTx'] !== '' ? { fromTx: search['fromTx'] } : {}),
  component: function InvoiceRoute() {
    const { invoiceId } = invoiceRoute.useParams();
    const { fromTx } = invoiceRoute.useSearch();
    return <InvoicePage invoiceId={invoiceId} fromTransaction={fromTx} />;
  },
});
const archivedInvoiceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'invoices/archive/$archivedId',
  component: function ArchivedInvoiceRoute() {
    const { archivedId } = archivedInvoiceRoute.useParams();
    return <ArchivedInvoicePage archivedId={archivedId} />;
  },
});
const estimatesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'estimates',
  validateSearch: (search: Record<string, unknown>): { tab?: EstimateTab; q?: string; sort?: string; order?: SortDirection } & ListFilterSearch => ({
    ...estimateSort.toSearch(estimateSort.parse(search)),
    ...(isEstimateTab(search['tab']) && search['tab'] !== 'issued' && { tab: search['tab'] }),
    ...(typeof search['q'] === 'string' && search['q'] !== '' && { q: search['q'] }),
    ...listFiltersToSearch(parseListFilters(search, ESTIMATE_FILTER_OPTIONS), ESTIMATE_FILTER_OPTIONS),
  }),
  component: function EstimatesRoute() {
    const search = estimatesRoute.useSearch();
    return <EstimateList tab={search.tab ?? 'issued'} search={search.q ?? ''} filters={parseListFilters(search, ESTIMATE_FILTER_OPTIONS)} sort={estimateSort.parse({ ...search })} />;
  },
});
const newEstimateRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'estimates/new',
  validateSearch: (search: Record<string, unknown>): { contactId?: string } => (typeof search['contactId'] === 'string' ? { contactId: search['contactId'] } : {}),
  component: function NewEstimateRoute() {
    const { contactId } = newEstimateRoute.useSearch();
    return <NewEstimatePage contactId={contactId} />;
  },
});
const estimateRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'estimates/$estimateId',
  component: function EstimateRoute() {
    const { estimateId } = estimateRoute.useParams();
    return <EstimatePage estimateId={estimateId} />;
  },
});
const calculatorRoute = createRoute({ getParentRoute: () => appRoute, path: 'calculator', component: CalculatorPage });
const calculationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'calculator/$calculationId',
  component: function CalculationRoute() {
    const { calculationId } = calculationRoute.useParams();
    return <CalculationPage key={calculationId} calculationId={calculationId} />;
  },
});
const calculatorSettingsRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/calculator', component: CalculatorSettingsPage });
const bankRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'bank',
  validateSearch: (search: Record<string, unknown>): { account?: string; view?: BankView; state?: TxFilter; q?: string; tx?: string; sort?: string; order?: BankSortDirection; upload?: true } & ListFilterSearch => ({
    ...bankSortToSearch(parseBankSort(search)),
    ...listFiltersToSearch(parseListFilters(search, BANK_FILTER_OPTIONS)),
    ...(typeof search['account'] === 'string' && search['account'] !== '' && { account: search['account'] }),
    ...(isBankView(search['view']) && search['view'] !== 'transactions' && { view: search['view'] }),
    ...(isTxFilter(search['state']) && search['state'] !== 'open' && { state: search['state'] }),
    ...(typeof search['q'] === 'string' && search['q'] !== '' && { q: search['q'] }),
    ...(typeof search['tx'] === 'string' && search['tx'] !== '' && { tx: search['tx'] }),
    ...((search['upload'] === true || search['upload'] === 'true' || search['upload'] === 1) && { upload: true as const }),
  }),
  component: function BankRoute() {
    const search = bankRoute.useSearch();
    // Around every state of the page (loading, empty, error), so that its width never changes while it loads.
    return (
      <div data-full-width>
        <BankPage search={search} />
      </div>
    );
  },
});
const bankFetchKeyRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'settings/bank-fetch',
  // Where the page leads back to is one of a fixed set, never an address (ADR-0033, section 3).
  validateSearch: (search: Record<string, unknown>): { back?: KeyBackTarget } => (isKeyBackTarget(search['back']) ? { back: search['back'] } : {}),
  component: function BankFetchKeyRoute() {
    const { back } = bankFetchKeyRoute.useSearch();
    return <BankFetchKeyPage back={back} />;
  },
});
const bankAccountsRoute =createRoute({ getParentRoute: () => appRoute, path: 'settings/bank-accounts', component: BankAccountsPage });
/** Where the bank sends the person back to after confirming the access (ADR-0032). */
const bankConnectionReturnRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'bank/connection/return',
  // `wait`: the bank does not send the person back (ADR-0077, section 3).
  validateSearch: (search: Record<string, unknown>): { account?: string; wait?: boolean } => ({
    ...(typeof search['account'] === 'string' && search['account'] !== '' && { account: search['account'] }),
    ...(search['wait'] === true && { wait: true }),
  }),
  component: function BankConnectionReturnRoute() {
    const { account, wait } = bankConnectionReturnRoute.useSearch();
    return <BankConnectionReturn bankAccountId={account} wait={wait === true} />;
  },
});
const ImportPage = lazyRouteComponent(() => import('../features/import/ImportPage'), 'ImportPage');
const importRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'settings/import',
  validateSearch: (search: Record<string, unknown>): { step?: ImportStep } => (isImportStep(search['step']) && search['step'] !== 'source' ? { step: search['step'] } : {}),
  component: function ImportRoute() {
    const { step } = importRoute.useSearch();
    return <ImportPage step={step ?? 'source'} />;
  },
});
const AgentHelpPage = lazyRouteComponent(() => import('../features/import/AgentHelpPage'), 'AgentHelpPage');
const importAgentRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/import/agent', component: AgentHelpPage });
const contactsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'contacts',
  validateSearch: (search: Record<string, unknown>): { sort?: string; order?: SortDirection } => contactSort.toSearch(contactSort.parse(search)),
  component: function ContactsRoute() {
    const search = contactsRoute.useSearch();
    const toSort = useSortNavigation('/contacts');
    return <ContactsPage sort={contactSort.parse({ ...search })} onSort={(next) => toSort(contactSort.toSearch(next))} />;
  },
});
const newContactRoute = createRoute({ getParentRoute: () => appRoute, path: 'contacts/new', component: NewContactPage });
const contactRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'contacts/$contactId',
  component: function ContactRoute() {
    const { contactId } = contactRoute.useParams();
    // Keyed: the form keeps what it was opened with, and would save the fields of the contact before under this one.
    return <ContactPage key={contactId} contactId={contactId} />;
  },
});
const itemsRoute = createRoute({ getParentRoute: () => appRoute, path: 'items', component: ItemsPage });
const newItemRoute = createRoute({ getParentRoute: () => appRoute, path: 'items/new', component: NewItemPage });
const itemRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'items/$itemId',
  component: function ItemRoute() {
    const { itemId } = itemRoute.useParams();
    return <ItemPage itemId={itemId} />;
  },
});
const companyRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/company', component: CompanyPage });
const layoutsRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/layouts', component: LayoutsPage });
const layoutRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'settings/layouts/$layoutId',
  component: function LayoutRoute() {
    const { layoutId } = layoutRoute.useParams();
    return <LayoutEditorPage layoutId={layoutId} />;
  },
});
const vehiclesRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/vehicles', component: VehiclesPage });
const categoriesRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/categories', component: CategoriesPage });
const openingBalancesRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/opening-balances', component: OpeningBalancesPage });
const mailSettingsRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/mail', component: MailSettingsPage });
const receiptRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'receipts/$receiptId',
  // `paid`: what was really paid, in minor units; the review opens the payment difference with it (the bank page links here).
  validateSearch: (search: Record<string, unknown>): { paid?: number } => {
    const paid = Number(search['paid']);
    return Number.isSafeInteger(paid) && paid > 0 ? { paid } : {};
  },
  // The review page carries the document viewer (and with it pdf.js): it is its own file, fetched when a receipt is opened.
  component: function ReceiptRoute() {
    const { receiptId } = receiptRoute.useParams();
    const { paid } = receiptRoute.useSearch();
    return <ReviewPage key={receiptId} receiptId={receiptId} paid={paid} />;
  },
});
const receiptSeriesListRoute = createRoute({ getParentRoute: () => appRoute, path: 'receipts/series', component: SeriesList });
const receiptSeriesNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'receipts/series/new',
  validateSearch: (search: Record<string, unknown>): { fromReceipt?: string } => (typeof search['fromReceipt'] === 'string' && search['fromReceipt'] !== '' ? { fromReceipt: search['fromReceipt'] } : {}),
  component: function ReceiptSeriesNewRoute() {
    const { fromReceipt } = receiptSeriesNewRoute.useSearch();
    return <NewSeriesPage fromReceiptId={fromReceipt} />;
  },
});
const receiptSeriesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'receipts/series/$seriesId',
  // `end`: open the dialog "Serie beenden" at once (the link of a hint about a stalled series).
  validateSearch: (search: Record<string, unknown>): { end?: true } => (search['end'] === true || search['end'] === 'true' ? { end: true } : {}),
  component: function ReceiptSeriesRoute() {
    const { seriesId } = receiptSeriesRoute.useParams();
    const { end } = receiptSeriesRoute.useSearch();
    return <SeriesPage key={seriesId} seriesId={seriesId} openEnd={end === true} />;
  },
});
const approvalsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'approvals',
  validateSearch: (search: Record<string, unknown>): { tab?: 'history'; q?: string } => ({
    ...(search['tab'] === 'history' && { tab: 'history' as const }),
    ...(typeof search['q'] === 'string' && search['q'].trim() !== '' && { q: search['q'].slice(0, SEARCH_MAX) }),
  }),
  component: function ApprovalsRoute() {
    const { tab, q } = approvalsRoute.useSearch();
    const current: ApprovalsTab = tab ?? 'pending';
    return <ApprovalsPage tab={current} search={q ?? ''} />;
  },
});
const InquiriesPage = lazyRouteComponent(() => import('../features/inquiries/InquiriesPage'), 'InquiriesPage');
const InquiryView = lazyRouteComponent(() => import('../features/inquiries/InquiryView'), 'InquiryView');
const inquiriesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'inquiries',
  validateSearch: (search: Record<string, unknown>): { filter?: Exclude<InquiryFilter, 'waiting'> } & ListFilterSearch => ({
    ...(search['filter'] === 'open' || search['filter'] === 'done' || search['filter'] === 'all' ? { filter: search['filter'] } : {}),
    ...listFiltersToSearch(parseListFilters(search, INQUIRY_FILTER_OPTIONS)),
  }),
  component: function InquiriesRoute() {
    const search = inquiriesRoute.useSearch();
    const onFilters = useFilterNavigation('/inquiries');
    return <InquiriesPage filter={search.filter ?? 'waiting'} filters={parseListFilters(search, INQUIRY_FILTER_OPTIONS)} onFilters={onFilters} />;
  },
});
const inquiryRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'inquiries/$inquiryId',
  component: function InquiryRoute() {
    const { inquiryId } = inquiryRoute.useParams();
    return <InquiryView key={inquiryId} inquiryId={inquiryId} />;
  },
});
const agentsRoute = createRoute({ getParentRoute: () => appRoute, path: 'agents', component: AgentsPage });
const vatRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'vat',
  validateSearch: (search: Record<string, unknown>): { year?: number; kind?: 'month' | 'quarter' } => ({
    ...(Number.isInteger(Number(search['year'])) && Number(search['year']) >= 2000 && Number(search['year']) <= 2100 && { year: Number(search['year']) }),
    ...((search['kind'] === 'month' || search['kind'] === 'quarter') && { kind: search['kind'] }),
  }),
  component: function VatRoute() {
    const { year, kind } = vatRoute.useSearch();
    return <VatOverview year={year ?? new Date().getFullYear()} kind={kind} />;
  },
});
const vatPeriodRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'vat/$kind/$year/$number',
  component: function VatPeriodRoute() {
    const { kind, year, number } = vatPeriodRoute.useParams();
    const ok = (kind === 'month' || kind === 'quarter') && Number.isInteger(Number(year)) && Number.isInteger(Number(number)) && Number(number) >= 1 && Number(number) <= (kind === 'month' ? 12 : 4);
    if (!ok) return <NotFound />;
    return <VatPeriod key={`${kind}-${year}-${number}`} period={{ kind: kind as 'month' | 'quarter', year: Number(year), number: Number(number) }} />;
  },
});
const zmRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'vat/zm',
  validateSearch: (search: Record<string, unknown>): { year?: number } => ({
    ...(Number.isInteger(Number(search['year'])) && Number(search['year']) >= 2000 && Number(search['year']) <= 2100 && { year: Number(search['year']) }),
  }),
  component: function ZmRoute() {
    const { year } = zmRoute.useSearch();
    return <ZmOverview year={year ?? new Date().getFullYear()} />;
  },
});
const zmPeriodRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'vat/zm/$kind/$year/$number',
  component: function ZmPeriodRoute() {
    const { kind, year, number } = zmPeriodRoute.useParams();
    const ok = (kind === 'month' || kind === 'quarter') && Number.isInteger(Number(year)) && Number.isInteger(Number(number)) && Number(number) >= 1 && Number(number) <= (kind === 'month' ? 12 : 4);
    if (!ok) return <NotFound />;
    return <ZmPeriod key={`${kind}-${year}-${number}`} period={{ kind: kind as 'month' | 'quarter', year: Number(year), number: Number(number) }} />;
  },
});
const JournalList = lazyRouteComponent(() => import('../features/journal/JournalList'), 'JournalList');
const journalRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'journal',
  validateSearch: (search: Record<string, unknown>): { status?: 'draft' | 'posted'; q?: string; sort?: string; order?: SortDirection } & ListFilterSearch => ({
    ...journalSort.toSearch(journalSort.parse(search)),
    ...((search['status'] === 'draft' || search['status'] === 'posted') && { status: search['status'] }),
    ...(typeof search['q'] === 'string' && search['q'] !== '' && { q: search['q'] }),
    ...listFiltersToSearch(parseListFilters(search, JOURNAL_FILTER_OPTIONS)),
  }),
  component: function JournalRoute() {
    const search = journalRoute.useSearch();
    const onFilters = useFilterNavigation('/journal');
    const toSort = useSortNavigation('/journal');
    return <JournalList initialStatus={search.status ?? 'all'} search={search.q ?? ''} filters={parseListFilters(search, JOURNAL_FILTER_OPTIONS)} onFilters={onFilters} sort={journalSort.parse({ ...search })} onSort={(next) => toSort(journalSort.toSearch(next))} />;
  },
});
const JournalDetail = lazyRouteComponent(() => import('../features/journal/JournalDetail'), 'JournalDetail');
const journalEntryRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'journal/$entryId',
  component: function JournalEntryRoute() {
    const { entryId } = journalEntryRoute.useParams();
    return <JournalDetail entryId={entryId} />;
  },
});
const AssetRegister = lazyRouteComponent(() => import('../features/assets/AssetRegister'), 'AssetRegister');
const AssetDetail = lazyRouteComponent(() => import('../features/assets/AssetDetail'), 'AssetDetail');
const assetsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'assets',
  validateSearch: (search: Record<string, unknown>): { year?: number } & ListFilterSearch => ({
    ...(Number.isInteger(Number(search['year'])) && Number(search['year']) >= 2000 && Number(search['year']) <= 2100 && { year: Number(search['year']) }),
    ...listFiltersToSearch(parseListFilters(search, ASSET_FILTER_OPTIONS)),
  }),
  component: function AssetsRoute() {
    const search = assetsRoute.useSearch();
    const onFilters = useFilterNavigation('/assets');
    return <AssetRegister year={search.year ?? new Date().getFullYear()} filters={parseListFilters(search, ASSET_FILTER_OPTIONS)} onFilters={onFilters} />;
  },
});
const yearEndRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'year-end',
  validateSearch: (search: Record<string, unknown>): { year?: number } => (Number.isInteger(Number(search['year'])) && Number(search['year']) >= 2000 && Number(search['year']) <= 2100 ? { year: Number(search['year']) } : {}),
  component: function YearEndRoute() {
    const { year } = yearEndRoute.useSearch();
    return <YearEndReport year={year ?? defaultReportYear(new Date())} />;
  },
});
const yearEndCloseRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'year-end/close',
  validateSearch: (search: Record<string, unknown>): { year?: number } => (Number.isInteger(Number(search['year'])) && Number(search['year']) >= 2000 && Number(search['year']) <= 2100 ? { year: Number(search['year']) } : {}),
  component: function YearEndCloseRoute() {
    const { year } = yearEndCloseRoute.useSearch();
    return <CloseYearPage year={year} />;
  },
});
/**
 * An old link `?year=2025` still works: it becomes the period of that calendar year (this year: "Dieses Jahr"; another: a custom range
 * of its days), and `year` leaves the address. A `period` in the same address wins.
 */
function privateSearchOf(search: Record<string, unknown>): ListFilterSearch {
  const year = Number(search['year']);
  const old = search['period'] === undefined && Number.isInteger(year) && year >= 2000 && year <= 2100;
  const source = old ? (year === new Date().getFullYear() ? { ...search, period: 'this-year' } : { ...search, period: 'custom', from: `${year}-01-01`, to: `${year}-12-31` }) : search;
  return listFiltersToSearch(parseListFilters(source, PRIVATE_FILTER_OPTIONS), PRIVATE_FILTER_OPTIONS);
}
const PrivatePage = lazyRouteComponent(() => import('../features/private/PrivatePage'), 'PrivatePage');
const privateRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'private',
  validateSearch: (search: Record<string, unknown>): ListFilterSearch => privateSearchOf(search),
  component: function PrivateRoute() {
    const search = privateRoute.useSearch();
    const onFilters = useFilterNavigation('/private', PRIVATE_FILTER_OPTIONS);
    return <PrivatePage filters={parseListFilters(search, PRIVATE_FILTER_OPTIONS)} onFilters={onFilters} />;
  },
});
const assetRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'assets/$assetId',
  component: function AssetRoute() {
    const { assetId } = assetRoute.useParams();
    return <AssetDetail assetId={assetId} />;
  },
});
const settingsRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings', component: SettingsPage });
const accountRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/account', component: AccountPage });
const appearanceRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/appearance', component: AppearancePage });
const securityRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/security', component: SecurityPage });
const sessionsRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/sessions', component: SessionsPage });
const accessLogRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'settings/access-log',
  validateSearch: (search: Record<string, unknown>): ListFilterSearch => listFiltersToSearch(parseListFilters(search, ACCESS_LOG_FILTER_OPTIONS)),
  component: function AccessLogRoute() {
    const search = accessLogRoute.useSearch();
    const onPeriod = useFilterNavigation('/settings/access-log');
    return <AccessLogPage period={parseListFilters(search, ACCESS_LOG_FILTER_OPTIONS)} onPeriod={onPeriod} />;
  },
});
const membersRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/members', component: MembersPage });
const memberActivityRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'settings/members/$memberId/activity',
  component: function MemberActivityRoute() {
    const { memberId } = memberActivityRoute.useParams();
    return <MemberActivityPage key={memberId} memberId={memberId} />;
  },
});
const handoverRoute = createRoute({ getParentRoute: () => appRoute, path: 'handover', component: HandoverPage });
const bookingFileRoute = createRoute({ getParentRoute: () => appRoute, path: 'booking-file', component: BookingFilePage });
const extractionRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/extraction', component: ExtractionPage });
const backupRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/backup', component: BackupPage });
const updateRoute = createRoute({ getParentRoute: () => appRoute, path: 'settings/update', component: UpdatePage });

const routeTree = rootRoute.addChildren([
  signInRoute,
  setupRoute,
  invitationRoute,
  startRoute,
  appRoute.addChildren([indexRoute, receiptsRoute, receiptSeriesListRoute, receiptSeriesNewRoute, receiptSeriesRoute, receiptRoute, bankRoute, bankConnectionReturnRoute, invoicesRoute, newInvoiceRoute, invoiceRoute, archivedInvoiceRoute, estimatesRoute, newEstimateRoute, estimateRoute, calculatorRoute, calculationRoute, calculatorSettingsRoute, contactsRoute, newContactRoute, contactRoute, itemsRoute, newItemRoute, itemRoute, companyRoute, layoutsRoute, layoutRoute, mailSettingsRoute, bankFetchKeyRoute, bankAccountsRoute, vehiclesRoute, categoriesRoute, openingBalancesRoute, importRoute, importAgentRoute, approvalsRoute, inquiriesRoute, inquiryRoute, agentsRoute, journalRoute, journalEntryRoute, privateRoute, yearEndRoute, yearEndCloseRoute, assetsRoute, assetRoute, vatRoute, vatPeriodRoute, zmRoute, zmPeriodRoute, settingsRoute, accountRoute, appearanceRoute, securityRoute, sessionsRoute, accessLogRoute, membersRoute, memberActivityRoute, handoverRoute, bookingFileRoute, extractionRoute, backupRoute, updateRoute]),
]);

export function createAppRouter(queryClient: QueryClient, history?: RouterHistory) {
  return createRouter({ routeTree, context: { queryClient }, defaultPreload: 'intent', scrollRestoration: true, defaultPendingComponent: Loading, defaultPendingMs: 300, ...(history !== undefined && { history }) });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
}

