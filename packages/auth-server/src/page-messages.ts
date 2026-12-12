/**
 * The words of the sign-in and consent pages, German (Austria) first and English complete (the English table is typed
 * against the German one, so a missing key does not compile). Formal "Sie". Values are inserted with `{name}`; the
 * page code escapes everything it inserts. The words for scopes and risks come from `@marie/shared-ui`, the same ones
 * the connected-agents screen uses.
 */
import type { Locale } from '@marie/shared-ui';

const de = {
  'page.lang': 'de-AT',
  'page.language': 'Sprache',
  'page.language.de': 'Deutsch',
  'page.language.en': 'English',
  'page.brand': 'MARIE',

  'client.application': 'Anwendung',
  'client.id': 'Client-ID',
  'client.returnsTo': 'Leitet Sie danach weiter zu',
  'client.wantsToUse': 'Möchte nutzen',
  'client.unregistered': 'Diese Anwendung wurde nicht vom Betreiber dieses Servers eingetragen. Ihren Namen wählt die Anwendung selbst. Fahren Sie nur fort, wenn Sie diese Verbindung selbst gestartet haben.',

  'login.title': 'Anmelden',
  'login.h1': 'Bei MARIE anmelden',
  'login.lead': 'Melden Sie sich mit Ihrem MARIE-Konto an, damit diese Anwendung für Sie arbeiten kann.',
  'login.demoLead': 'Demo-Anmeldung (Spike): ein Demo-Benutzer, keine echten Konten.',
  'login.email': 'E-Mail-Adresse',
  'login.username': 'Benutzername',
  'login.password': 'Passwort',
  'login.continue': 'Weiter',
  'login.signIn': 'Anmelden',
  'login.demoWrong': 'Benutzername oder Passwort stimmt nicht.',

  'second.title': 'Zweiter Faktor',
  'second.h1': 'Zweiter Faktor',
  'second.lead': 'Geben Sie den Code aus Ihrer Authenticator-App ein, oder einen Wiederherstellungscode.',
  'second.code': 'Code',
  'second.signIn': 'Anmelden',

  'consent.title': 'Zugriff erlauben',
  'consent.h1': 'Zugriff erlauben?',
  'consent.signedInDemo': 'Angemeldet als {name}.',
  'consent.signedIn': 'Angemeldet als {name}. Die Anwendung arbeitet in {organization} (Ihre Rolle dort: {role}). Die Berechtigung bleibt an diese Organisation gebunden.',
  'consent.legend': 'Angeforderte Berechtigungen. Nicht angekreuzte Berechtigungen werden nicht erteilt.',
  'consent.reconnect': 'Diese Anwendung ist schon verbunden. Bestätigen Sie die Berechtigungen, um sie wieder zu verbinden.',
  'consent.none': 'Diese Anwendung hat keine Berechtigung angefordert, die dieser Server erteilen kann.',
  'consent.selectAll': 'Alle auswählen',
  'consent.selectNone': 'Alle abwählen',
  'consent.approve': 'Erlauben',
  'consent.deny': 'Ablehnen',
  'consent.notAllowed': 'Ihre Rolle in dieser Organisation darf diese Berechtigung nicht erteilen.',
  'consent.agentsOff': 'In dieser Organisation darf Ihre Rolle keine Anwendung verbinden. Bitten Sie die Inhaberin oder den Inhaber, das in der Mitgliederverwaltung zu erlauben.',
  'consent.tickOne': 'Kreuzen Sie mindestens eine Berechtigung an, oder wählen Sie „Ablehnen“.',
  'consent.commands': 'Befehle anzeigen ({count})',
  'consent.risk': 'Höchste Stufe: {risk}, {text}',
  'consent.riskLabel': 'Meist',
  'consent.approvals': 'Enthält {count} Aktionen, die auf Ihre Freigabe warten.',
  'consent.approvalsOne': 'Enthält 1 Aktion, die auf Ihre Freigabe wartet.',
  'role.owner': 'Inhaber',
  'role.member': 'Mitglied',
  'role.advisor_reads': 'Steuerberatung, liest',
  'role.advisor_books': 'Steuerberatung, bucht',

  'error.title': 'Fehler',
  'error.h1': 'Etwas ist schiefgegangen',
  'error.expired': 'Diese Anmeldesitzung ist abgelaufen oder wurde nicht in diesem Browser gestartet. Beginnen Sie erneut in der Anwendung.',
  'error.wrongSession': 'Diese Seite gehört nicht zu Ihrer aktuellen Anmeldesitzung.',
  'error.sessionEnded': 'Ihre MARIE-Sitzung ist beendet oder gehört jemand anderem. Beginnen Sie erneut in der Anwendung.',
  'error.unsupportedStep': 'Dieser Schritt „{step}“ wird nicht unterstützt.',
  'error.crossSite': 'Anfrage von einer fremden Website abgelehnt.',
  'error.badForm': 'Das Formular ist nicht zulässig oder zu groß.',
  'error.csrf': 'Das Formular-Token fehlt oder stimmt nicht. Laden Sie die Seite neu und versuchen Sie es noch einmal.',
  'error.notWaitingLogin': 'Es wird gerade keine Anmeldung erwartet.',
  'error.noSuchStep': 'Diesen Schritt gibt es nicht.',
  'error.signInFailed': 'Die Anmeldung ist fehlgeschlagen.',
  'error.notWaitingDecision': 'Es wird gerade keine Entscheidung erwartet.',
  'error.noUser': 'Es ist niemand angemeldet.',
  'error.grantGone': 'Die Berechtigung dieser Sitzung gibt es nicht mehr.',
  'error.unexpected': 'Unerwarteter Fehler.',

  'reason.invalid_credentials': 'E-Mail-Adresse oder Passwort stimmt nicht.',
  'reason.too_many_attempts': 'Zu viele Versuche. Versuchen Sie es in {seconds} Sekunden erneut.',
  'reason.invalid_pending_token': 'Der Anmeldeschritt ist abgelaufen. Beginnen Sie erneut mit Ihrem Passwort.',
  'reason.invalid_code': 'Der Code stimmt nicht oder wurde schon verwendet.',
  'reason.invalid_code_restart': 'Der Code stimmt nicht. Beginnen Sie erneut mit Ihrem Passwort.',
  'reason.invalid_input': 'Die E-Mail-Adresse ist nicht gültig.',
} as const;

export type PageMessageKey = keyof typeof de;

const en: Record<PageMessageKey, string> = {
  'page.lang': 'en',
  'page.language': 'Language',
  'page.language.de': 'Deutsch',
  'page.language.en': 'English',
  'page.brand': 'MARIE',

  'client.application': 'Application',
  'client.id': 'Client ID',
  'client.returnsTo': 'Returns you to',
  'client.wantsToUse': 'Wants to use',
  'client.unregistered': 'This application was not registered by the operator of this server. Its name is chosen by the application itself. Only continue if you started this connection yourself.',

  'login.title': 'Sign in',
  'login.h1': 'Sign in to MARIE',
  'login.lead': 'Sign in with your MARIE account to let this application work for you.',
  'login.demoLead': 'Demo sign-in (spike): one demo user, not real accounts.',
  'login.email': 'E-mail address',
  'login.username': 'User name',
  'login.password': 'Password',
  'login.continue': 'Continue',
  'login.signIn': 'Sign in',
  'login.demoWrong': 'User name or password is wrong.',

  'second.title': 'Second factor',
  'second.h1': 'Second factor',
  'second.lead': 'Enter the code from your authenticator app, or a recovery code.',
  'second.code': 'Code',
  'second.signIn': 'Sign in',

  'consent.title': 'Allow access',
  'consent.h1': 'Allow access?',
  'consent.signedInDemo': 'Signed in as {name}.',
  'consent.signedIn': 'Signed in as {name}. The application will work in {organization} (your role there: {role}). The permission stays with that organization.',
  'consent.legend': 'Permissions requested. Unticked permissions are not granted.',
  'consent.reconnect': 'This application is already connected. Confirm its permissions to reconnect it.',
  'consent.none': 'This application asked for no permission that this server can grant.',
  'consent.selectAll': 'Select all',
  'consent.selectNone': 'Clear all',
  'consent.approve': 'Allow',
  'consent.deny': 'Deny',
  'consent.notAllowed': 'Your role in this organization may not grant this permission.',
  'consent.agentsOff': 'You may not connect an application in this organization. Ask the owner to allow it in the member settings.',
  'consent.tickOne': 'Tick at least one permission, or press Deny.',
  'consent.commands': 'Show commands ({count})',
  'consent.risk': 'Highest level: {risk}, {text}',
  'consent.riskLabel': 'Mostly',
  'consent.approvals': 'Contains {count} actions that wait for your approval.',
  'consent.approvalsOne': 'Contains 1 action that waits for your approval.',
  'role.owner': 'Owner',
  'role.member': 'Member',
  'role.advisor_reads': 'Tax advisor, reads',
  'role.advisor_books': 'Tax advisor, books',

  'error.title': 'Error',
  'error.h1': 'Something went wrong',
  'error.expired': 'This sign-in session has expired or was not started in this browser. Start again from the application.',
  'error.wrongSession': 'This page does not belong to your current sign-in session.',
  'error.sessionEnded': 'Your MARIE session ended or belongs to someone else. Start again from the application.',
  'error.unsupportedStep': 'Unsupported step "{step}".',
  'error.crossSite': 'Cross-site request refused.',
  'error.badForm': 'Unsupported or oversized form.',
  'error.csrf': 'The form token is missing or wrong. Reload the page and try again.',
  'error.notWaitingLogin': 'Not waiting for a sign-in.',
  'error.noSuchStep': 'No such step.',
  'error.signInFailed': 'Signing in failed.',
  'error.notWaitingDecision': 'Not waiting for a decision.',
  'error.noUser': 'No signed-in user.',
  'error.grantGone': 'The grant for this session no longer exists.',
  'error.unexpected': 'Unexpected error.',

  'reason.invalid_credentials': 'The e-mail address or the password is wrong.',
  'reason.too_many_attempts': 'Too many attempts. Try again in {seconds} seconds.',
  'reason.invalid_pending_token': 'The sign-in step expired. Start again with your password.',
  'reason.invalid_code': 'The code is wrong or was used already.',
  'reason.invalid_code_restart': 'The code is wrong. Start again with your password.',
  'reason.invalid_input': 'The e-mail address is not valid.',
};

const TABLES: Readonly<Record<Locale, Readonly<Record<PageMessageKey, string>>>> = { 'de-AT': de, en };

export type Translate = (key: PageMessageKey, values?: Readonly<Record<string, string | number>>) => string;

/** Plain `{name}` insertion; the caller escapes the result for HTML. */
export function translator(locale: Locale): Translate {
  const table = TABLES[locale];
  return (key, values) => table[key].replace(/\{(\w+)\}/gu, (whole, name: string) => (values !== undefined && name in values ? String(values[name]) : whole));
}

export const PAGE_MESSAGE_KEYS: readonly PageMessageKey[] = Object.keys(de) as PageMessageKey[];
export const PAGE_MESSAGES = TABLES;
