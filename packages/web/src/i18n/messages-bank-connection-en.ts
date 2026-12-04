import type { bankConnectionDe } from './messages-bank-connection-de';

/** Connecting a bank account to its bank (ADR-0032, slice 2b). */
export const bankConnectionEn: Record<keyof typeof bankConnectionDe, string> = {
  // --- the connection on the bank page
  'bankConn.title': 'Connection to the bank',
  'bankConn.none': 'This bank account is not connected to the bank. You keep reading statements from files.',
  'bankConn.connect': 'Connect bank',
  'bankConn.noIban': 'Without an IBAN this bank account cannot be connected: the connection is matched through the IBAN. Enter the IBAN in the bank accounts.',
  'bankConn.bank': 'Bank',
  'bankConn.from': 'Fetch from',
  'bankConn.until': 'Consent until',
  'bankConn.end': 'End connection',
  'bankConn.endLabel': 'End the connection to {bank}',
  'bankConn.active': 'Connected',
  'bankConn.consent.soon': '{days, plural, =0 {Your bank\'\'s consent ends today} one {Your bank\'\'s consent ends tomorrow} other {Your bank\'\'s consent ends in # days}}. To renew it, end the connection and connect the bank again; statement files cover the time in between.',
  'bankConn.consent.over': 'Your bank\'\'s consent has ended. End the connection and connect the bank again; statement files cover the time in between.',
  'bankConn.needsPerson.title': 'The connection must be renewed',
  'bankConn.needsPerson.body': 'The bank asks for your confirmation again. To renew it, end the connection and connect the bank again.',
  'bankConn.ended': 'Connection ended, fetched until {date}.',

  // --- dialog: connect
  'bankConn.connect.title': 'Connect bank: {name}',
  'bankConn.search': 'Search for a bank',
  'bankConn.search.hint': 'Name, BIC or bank code, at least 2 characters. Every search is a request to the provider.',
  'bankConn.search.button': 'Search',
  'bankConn.search.searching': 'Searching …',
  'bankConn.search.none': 'No bank found.',
  'bankConn.search.count': '{count, plural, one {# bank found} other {# banks found}}',
  'bankConn.results': 'Banks found',
  'bankConn.pick': 'Choose this bank',
  'bankConn.picked': 'Chosen: {name}',
  'bankConn.beta': 'Beta',
  'bankConn.noRedirect': 'Cannot be connected: this bank asks for the sign-in details in the application. MARIE does not pass them on.',
  'bankConn.fetchFrom': 'Fetch from',
  'bankConn.fetchFrom.hint': 'Statement files cover the days before this date, the fetch from the bank covers the days from it.',
  'bankConn.privacy': 'Your bank\'\'s data passes through the provider YAXI. Afterwards you confirm the access on your bank\'\'s own page; MARIE never sees your sign-in details.',
  'bankConn.confirm': 'Continue to the bank',
  'bankConn.starting': 'Starting …',
  'bankConn.pickFirst': 'Choose a bank first.',

  // --- dialog: end
  'bankConn.end.title': 'End the connection to {bank}',
  'bankConn.end.lastDay': 'Last day of the fetch',
  'bankConn.end.lastDay.hint': 'From the day after, statement files take over again.',
  'bankConn.end.body': 'Once ended, MARIE no longer fetches transactions. This cannot be undone: to fetch again, connect the bank again.',
  'bankConn.end.confirm': 'End connection',

  // --- return page
  'bankReturn.title': 'Connection to the bank',
  'bankReturn.waiting': 'Asking the bank …',
  'bankReturn.waiting.hint': 'This takes a moment. Please keep this page open.',
  'bankReturn.timeout.title': 'The bank does not answer',
  'bankReturn.timeout.body': 'There is still no result after three minutes. Check your online banking and start the connection again if needed.',
  'bankReturn.redirect.title': 'The bank needs another confirmation',
  'bankReturn.redirect.body': 'Go to your bank\'\'s page once more to confirm the access.',
  'bankReturn.redirect.button': 'Go to the bank',
  'bankReturn.connected.title': 'Bank connected',
  'bankReturn.connected.body': '{bank} is connected to the bank account. The fetch starts on {date}.',
  'bankReturn.failed.title': 'The connection did not work out',
  'bankReturn.bankSays': 'The bank says',
  'bankReturn.noAccount': 'No bank account was given.',
  'bankReturn.back': 'Back to the bank page',

  // --- why a step failed
  'bankConn.failure.canceled': 'The connection was canceled.',
  'bankConn.failure.unsupported_bank': 'This bank cannot be connected this way.',
  'bankConn.failure.expired': 'The connection was no longer valid, for example because it was open too long or the server restarted. Start it again.',
  'bankConn.failure.needs_person': 'The bank asks for your confirmation. Start the connection again.',
  'bankConn.failure.limit_reached': 'The bank allows no more fetches today without you present. Try again tomorrow.',
  'bankConn.failure.period_out_of_bounds': 'The bank does not deliver transactions that far back. Choose a later date for "Fetch from".',
  'bankConn.failure.provider_error': 'The provider reported an error. Try again later.',
  'bankConn.failure.busy': 'The provider is being asked too often right now. Try again in a minute.',
  'bankConn.failure.deadline': 'The provider did not answer in time. Try again.',
  'bankConn.failure.account_not_found': 'The bank knows no account with the IBAN and currency of this bank account. Nothing was saved.',

  // --- command errors
  'error.domain.bank_fetch_off': 'The automatic fetch from the bank is not set up in this installation. Import statements as files.',
  'error.domain.bank_connection_exists': 'This bank account has a connection already. End it before connecting again.',
  'error.domain.unknown_bank_connection': 'This bank account has no existing connection.',
  'error.domain.bank_account_iban_missing': 'This bank account has no IBAN. Enter it in the bank accounts before connecting the bank.',
  'error.domain.bank_connection_needs_person': 'The bank asks for your consent again. Renew the connection on the bank page.',
  'error.domain.bank_statement_fetch_followed': 'The bank was fetched again after this. Discard the later fetched statement first.',
};
