/**
 * The wording of scopes and risk classes, shared by the consent page and the connected-agents screen so that a person
 * reads the same words when granting and when looking at a grant. Plain language first; the commands behind a scope are
 * shown on demand by both. A scope this table does not know is shown by its own name with a generic sentence, never hidden.
 */
import type { Locale } from './locale.js';

export interface ScopeText {
  readonly title: string;
  readonly text: string;
}

type Wording = Readonly<Record<Locale, ScopeText>>;

const SCOPES: Readonly<Record<string, Wording>> = {
  'ledger:read': {
    'de-AT': { title: 'Buchhaltung ansehen', text: 'Konten, Buchungen, Steuereinstellungen, Umsatzsteuerzeiträume und Voranmeldungen lesen. Es wird nichts verändert.' },
    en: { title: 'View the books', text: 'Read accounts, entries, tax settings, VAT periods and returns. Nothing is changed.' },
  },
  'ledger:write': {
    'de-AT': { title: 'Konten und Entwürfe vorbereiten', text: 'Konten anlegen, Buchungsentwürfe erstellen und verwerfen, Kontenplan und Steuereinstellungen vorschlagen. Gebuchte Einträge bleiben unberührt; Vorhaben, die sich nicht rückgängig machen lassen, warten auf Ihre Freigabe.' },
    en: { title: 'Prepare accounts and drafts', text: 'Create accounts, draft and discard entries, propose the chart of accounts and tax settings. Posted entries stay untouched; actions that cannot be undone wait for your approval.' },
  },
  'ledger:post': {
    'de-AT': { title: 'Buchungen festschreiben', text: 'Entwürfe buchen, gebuchte Einträge stornieren und Geschäftsjahre abschließen. Jede dieser Handlungen wartet auf Ihre Freigabe.' },
    en: { title: 'Post entries', text: 'Post drafts, reverse posted entries and close fiscal years. Each of these actions waits for your approval.' },
  },
  'receipts:read': {
    'de-AT': { title: 'Belege ansehen', text: 'Belege mit Beträgen und Status lesen. Die Dateien selbst gehören zu einer eigenen Berechtigung.' },
    en: { title: 'View receipts', text: 'Read receipts with their amounts and status. The files themselves need their own permission.' },
  },
  'receipts:write': {
    'de-AT': { title: 'Belege erfassen und bearbeiten', text: 'Belege anlegen, ändern, als bereit markieren, ablehnen und daraus Buchungsentwürfe erstellen.' },
    en: { title: 'Capture and edit receipts', text: 'Add and change receipts, mark them ready, reject them and prepare draft entries from them.' },
  },
  'bank:read': {
    'de-AT': { title: 'Bankkonten und Bankbewegungen ansehen', text: 'Die Bankkonten (Name, IBAN, Startdatum), die hochgeladenen Kontoauszüge samt Vorschau und die Bankbewegungen mit Betrag, Gegenseite und Verwendungszweck lesen. Es wird nichts verändert.' },
    en: { title: 'View bank accounts and transactions', text: 'Read the bank accounts (name, IBAN, start date), the uploaded statements with their preview and the bank transactions with amount, counterparty and remittance text. Nothing is changed.' },
  },
  'bank:write': {
    'de-AT': { title: 'Bankkonten verwalten und Kontoauszüge einlesen', text: 'Bankkonten anlegen und ändern (Name, IBAN, Startdatum, aktiv; ein weiteres Bankkonto legt auch ein eigenes Konto im Kontenplan an). Kontoauszüge (camt.053, CSV) hochladen, einlesen oder wieder verwerfen und Bankbewegungen beiseitelegen. Gebucht wird dabei nichts.' },
    en: { title: 'Manage bank accounts and import statements', text: 'Create and change bank accounts (name, IBAN, start date, active; a further bank account also creates an account of its own in the chart). Upload and import bank statements (camt.053, CSV) or discard them again, and set bank transactions aside. Nothing is booked by this.' },
  },
  'bank_connections:write': {
    'de-AT': { title: 'Bankverbindungen herstellen und abrufen', text: 'Ein Bankkonto mit der Bank verbinden, die Verbindung erneuern oder beenden und Umsätze von der Bank abrufen.' },
    en: { title: 'Connect banks and fetch transactions', text: 'Connect a bank account to the bank, renew or end the connection and fetch transactions from the bank.' },
  },
  'setup:write': {
    'de-AT': { title: 'Einrichtungsliste bedienen', text: 'Die Herkunft (Neustart oder Umzug) angeben und die Einrichtungsliste ausblenden oder wieder einblenden.' },
    en: { title: 'Use the set-up list', text: 'Say where the books come from (new start or move) and hide or show the set-up list again.' },
  },
  'handover:export': {
    'de-AT': { title: 'Übergabepaket herunterladen', text: 'Das Übergabepaket eines Zeitraums ansehen (Vorschau) und als ZIP herunterladen: Journal, Salden, Belege, Rechnungen und alle Dokumentdateien. Jeder Download wird protokolliert. Nur für Personen, nie für einen Agenten.' },
    en: { title: 'Download the handover package', text: 'See what the handover package of a period holds (preview) and download it as a ZIP: journal, balances, receipts, invoices and every document file. Every download is logged. For people only, never for an agent.' },
  },
  'booking_file:write': {
    'de-AT': { title: 'Kontenplan der Steuerberatung hochladen und zuordnen', text: 'Den Kontenplan der Kanzlei hochladen und die Konten von MARIE seinen Nummern zuordnen. Gebucht wird dabei nichts. Nur für Personen, nie für einen Agenten.' },
    en: { title: "Upload and assign the tax advisor's chart of accounts", text: "Upload the office's chart of accounts and assign MARIE's accounts to its numbers. Nothing is booked by this. For people only, never for an agent." },
  },
  'inquiries:read': {
    'de-AT': { title: 'Rückfragen lesen', text: 'Die Rückfragen zwischen der Organisation und ihrer Steuerberatung mit allen Beiträgen lesen, auch die eigenen Entwürfe.' },
    en: { title: 'Read inquiries', text: 'Read the inquiries between the organization and its tax advisors with all their posts, including your own drafts.' },
  },
  'inquiries:write': {
    'de-AT': { title: 'Rückfragen stellen und beantworten', text: 'Rückfragen stellen und Beiträge schreiben. Ein Agent schreibt nur Entwürfe, die Sie selbst absenden.' },
    en: { title: 'Ask and answer inquiries', text: 'Ask inquiries and write posts. An agent writes drafts only, which you send yourself.' },
  },
  'extraction_settings:write': {
    'de-AT': { title: 'Belegerkennung einrichten', text: 'Die Adresse der Ollama-Installation prüfen (sie wird nach ihren Modellen gefragt, es wird kein Dokument gesendet) und festlegen, ob und mit welchem Modell Belege gelesen werden. Die Adresse bestimmt, wohin Ihre Dokumente geschickt werden: jede Änderung wartet auf Ihre Freigabe.' },
    en: { title: 'Set up document reading', text: 'Check the address of the Ollama installation (it is asked for its models, no document is sent) and decide whether and with which model documents are read. The address decides where your documents are sent: each change waits for your approval.' },
  },
  'calculation_settings:write': {
    'de-AT': { title: 'Kalkulator einrichten', text: 'Festlegen, welches Modell angesagte Projekte liest, was es dabei sehen darf, und Aufschlag, Reserve und eigene Regeln. Die Einstellung bestimmt, wohin der Text Ihrer Projekte geschickt wird: jede Änderung wartet auf Ihre Freigabe. Einen öffentlichen Anbieter erlauben nur Sie selbst.' },
    en: { title: 'Set up the calculator', text: 'Decide which model reads the projects you tell, what it may see, and the surcharge, the reserve and your own rules. The setting decides where the text of your projects is sent: each change waits for your approval. Only you yourself can allow a public provider.' },
  },
  'extraction_provider:write': {
    'de-AT': { title: 'Anbieter für die Belegerkennung freigeben', text: 'Nur für Personen: erlauben, dass Belege an einen öffentlichen Anbieter (zum Beispiel Hetzner) gesendet werden, die Zustimmung widerrufen sowie das Token des Anbieters eintragen und entfernen. Das Token wird nie angezeigt.' },
    en: { title: 'Release a provider for document reading', text: 'People only: allow documents to be sent to a public provider (for example Hetzner), withdraw that consent, and store and remove the provider\'s token. The token is never shown.' },
  },
  'members:read': {
    'de-AT': { title: 'Mitglieder und Einladungen ansehen', text: 'Wer in der Organisation mitarbeitet, mit Rolle und Enddatum, und welche Einladungen offen sind.' },
    en: { title: 'View members and invitations', text: 'See who works in the organization, with role and end date, and which invitations are open.' },
  },
  'members:write': {
    'de-AT': { title: 'Mitglieder einladen und verwalten', text: 'Personen einladen, Einladungen zurückziehen, Rollen und Enddaten ändern und Mitgliedschaften beenden.' },
    en: { title: 'Invite and manage members', text: 'Invite people, withdraw invitations, change roles and end dates and end memberships.' },
  },
  'files:read': {
    'de-AT': { title: 'Belegdateien lesen', text: 'Den Inhalt der Belegdateien und der ausgestellten Rechnungen (PDF, Bilder) abrufen. Jeder Abruf wird im Zugriffsprotokoll festgehalten.' },
    en: { title: 'Read receipt files', text: 'Fetch the content of receipt files and issued invoices (PDF, images). Every access is recorded in the access log.' },
  },
  'contacts:read': {
    'de-AT': { title: 'Kontakte ansehen', text: 'Kunden und Lieferanten mit Anschrift, UID und Zahlungsbedingungen lesen.' },
    en: { title: 'View contacts', text: 'Read customers and suppliers with address, VAT ID and payment terms.' },
  },
  'contacts:write': {
    'de-AT': { title: 'Kontakte anlegen und ändern', text: 'Kontakte anlegen, ändern und archivieren. Bereits ausgestellte Rechnungen behalten ihre Daten.' },
    en: { title: 'Create and edit contacts', text: 'Create, change and archive contacts. Invoices already issued keep their data.' },
  },
  'items:read': {
    'de-AT': { title: 'Artikel ansehen', text: 'Den Artikelstamm lesen: Nummer, Name, Text, Einheit, Nettopreis, Konto und Steuercode.' },
    en: { title: 'View items', text: 'Read the items catalogue: number, name, text, unit, net price, account and tax code.' },
  },
  'items:write': {
    'de-AT': { title: 'Artikel anlegen und ändern', text: 'Artikel anlegen, ändern, archivieren und löschen, solange keine Rechnung und kein Angebot sie verwendet. Bereits geschriebene Belege ändern sich dadurch nicht.' },
    en: { title: 'Create and edit items', text: 'Create, change, archive and delete items as long as no invoice or estimate uses them. Documents already written do not change.' },
  },
  'invoices:read': {
    'de-AT': { title: 'Rechnungen ansehen', text: 'Rechnungen mit Positionen, Beträgen, Status und Zahlungen lesen, Entwürfe prüfen und als Vorschau ansehen, eigene Firmendaten und Nummernkreise lesen.' },
    en: { title: 'View invoices', text: 'Read invoices with lines, amounts, status and payments, check drafts and preview them, read your own business data and number series.' },
  },
  'invoices:write': {
    'de-AT': { title: 'Rechnungsentwürfe vorbereiten', text: 'Rechnungsentwürfe anlegen, ändern und verwerfen und die Firmendaten für Rechnungen pflegen. Ausstellen und Stornieren sind eine eigene Berechtigung.' },
    en: { title: 'Prepare invoice drafts', text: 'Create, change and discard invoice drafts and maintain your business data for invoices. Issuing and cancelling are a permission of their own.' },
  },
  'invoices:issue': {
    'de-AT': { title: 'Rechnungen ausstellen und stornieren', text: 'Rechnungen mit fortlaufender Nummer ausstellen, stornieren und Nummernkreise einstellen. Eine ausgestellte Rechnung lässt sich nicht mehr ändern; jede dieser Handlungen wartet auf Ihre Freigabe.' },
    en: { title: 'Issue and cancel invoices', text: 'Issue invoices with a consecutive number, cancel them and set number series. An issued invoice can no longer be changed; each of these actions waits for your approval.' },
  },
  'estimates:read': {
    'de-AT': { title: 'Angebote ansehen', text: 'Angebote mit Positionen, Beträgen, Status und Gültigkeit lesen, Entwürfe prüfen und als Vorschau ansehen. Auch die Kalkulationen dazu lesen, mit Einkaufspreisen, Aufschlag und Reserve.' },
    en: { title: 'View estimates', text: 'Read estimates with lines, amounts, status and validity, check drafts and preview them. Also read the calculations behind them, with purchase prices, surcharge and reserve.' },
  },
  'estimates:write': {
    'de-AT': { title: 'Angebotsentwürfe vorbereiten', text: 'Angebotsentwürfe anlegen, ändern, verwerfen und duplizieren, ausgestellte Angebote als angenommen oder abgelehnt markieren. Projekte kalkulieren, auch mit dem dafür eingerichteten Modell. Ausstellen ist eine eigene Berechtigung.' },
    en: { title: 'Prepare estimate drafts', text: 'Create, change, discard and duplicate estimate drafts, mark issued estimates accepted or declined. Calculate projects, also with the model set up for it. Issuing is a permission of its own.' },
  },
  'estimates:issue': {
    'de-AT': { title: 'Angebote ausstellen', text: 'Angebote mit fortlaufender Nummer ausstellen. Ein ausgestelltes Angebot lässt sich nicht mehr ändern; jede dieser Handlungen wartet auf Ihre Freigabe.' },
    en: { title: 'Issue estimates', text: 'Issue estimates with a consecutive number. An issued estimate can no longer be changed; each of these actions waits for your approval.' },
  },
  'documents:send': {
    'de-AT': { title: 'Belege per E-Mail versenden', text: 'Ausgestellte Rechnungen, Stornorechnungen und Angebote als PDF per E-Mail versenden. Ein Versand lässt sich nicht zurücknehmen; jede dieser Handlungen wartet auf Ihre Freigabe.' },
    en: { title: 'Send documents by e-mail', text: 'Send issued invoices, cancellations and estimates as a PDF by e-mail. A sent e-mail cannot be taken back; each of these actions waits for your approval.' },
  },
  'filings:write': {
    'de-AT': { title: 'Voranmeldungen vorbereiten', text: 'Umsatzsteuervoranmeldungen als Entwurf berechnen und verwerfen. „Als eingereicht markieren“ und Korrekturen warten auf Ihre Freigabe.' },
    en: { title: 'Prepare VAT returns', text: 'Compute and discard VAT return drafts. Marking a return as submitted and starting a correction wait for your approval.' },
  },
  'import:read': {
    'de-AT': { title: 'Import aus einem Altsystem ansehen', text: 'Den Importentwurf lesen: gewählter Export, Zuordnungen, Vorschau und die Belege, die beim Import ausscheiden, samt Namen und Beträgen. Es wird nichts verändert.' },
    en: { title: 'View the import from a previous system', text: 'Read the import draft: the export chosen, the mappings, the preview and the documents that fall out of the import, with names and amounts. Nothing is changed.' },
  },
  'import:write': {
    'de-AT': { title: 'Daten aus einem anderen System übernehmen', text: 'Konten, Buchungen und Belege aus einem Altsystem importieren. Den Importentwurf ändern (Export, Jahre, Zuordnungen, Entscheidungen) ist ein Entwurf; jeder Importschritt selbst wartet auf Ihre Freigabe.' },
    en: { title: 'Import data from another system', text: 'Import accounts, entries and receipts from a previous system. Changing the import draft (export, years, mappings, decisions) only prepares; each import step itself waits for your approval.' },
  },
  'audit:read': {
    'de-AT': { title: 'Prüfprotokoll kontrollieren', text: 'Prüfen, ob das Änderungsprotokoll lückenlos und unverändert ist.' },
    en: { title: 'Check the audit log', text: 'Verify that the change log is complete and unaltered.' },
  },
  'agents:read': {
    'de-AT': { title: 'Verbundene Agenten ansehen', text: 'Nur für Personen: Zugänge und Aktivität verbundener Agenten ansehen.' },
    en: { title: 'View connected agents', text: 'People only: see the access and activity of connected agents.' },
  },
  'agents:write': {
    'de-AT': { title: 'Agentenzugänge widerrufen', text: 'Nur für Personen: einen Agentenzugang widerrufen.' },
    en: { title: 'Revoke agent access', text: 'People only: revoke an agent connection.' },
  },
  'mail_settings:read': {
    'de-AT': { title: 'E-Mail-Server ansehen', text: 'Nur für Personen: die Einstellungen des E-Mail-Servers ansehen (das Passwort wird nie angezeigt).' },
    en: { title: 'View mail server settings', text: 'People only: see the mail server settings (the password is never shown).' },
  },
  'mail_settings:write': {
    'de-AT': { title: 'E-Mail-Server einrichten', text: 'Nur für Personen: die Zugangsdaten des E-Mail-Servers ändern und eine Testnachricht senden.' },
    en: { title: 'Set up the mail server', text: 'People only: change the mail server credentials and send a test message.' },
  },
  'bank_fetch_key:read': {
    'de-AT': { title: 'YAXI-Schlüssel ansehen', text: 'Nur für Personen: sehen, ob der Schlüssel des YAXI-Kontos für den Bankabruf eingetragen ist (das Geheimnis wird nie angezeigt).' },
    en: { title: 'View the YAXI key', text: 'People only: see whether the key of the YAXI account for the bank fetch is entered (the secret is never shown).' },
  },
  'bank_fetch_key:write': {
    'de-AT': { title: 'YAXI-Schlüssel einrichten', text: 'Nur für Personen: den Schlüssel des YAXI-Kontos für den Bankabruf eintragen, ersetzen oder entfernen.' },
    en: { title: 'Set up the YAXI key', text: 'People only: enter, replace or remove the key of the YAXI account for the bank fetch.' },
  },
  'file_access:read': {
    'de-AT': { title: 'Zugriffsprotokoll der Dateien ansehen', text: 'Nur für Personen: sehen, wer welche Belegdatei geöffnet hat.' },
    en: { title: 'View the file access log', text: 'People only: see who opened which receipt file.' },
  },
};

const GENERIC: Readonly<Record<Locale, (scope: string) => ScopeText>> = {
  'de-AT': (scope) => ({ title: scope, text: 'Eine Berechtigung, für die es noch keine Beschreibung gibt. Die zugehörigen Befehle sind unten aufgeführt.' }),
  en: (scope) => ({ title: scope, text: 'A permission without a description yet. The commands behind it are listed below.' }),
};

export function describeScope(scope: string, locale: Locale): ScopeText {
  return SCOPES[scope]?.[locale] ?? GENERIC[locale](scope);
}

export type RiskKey = 'read' | 'draft' | 'book' | 'irreversible';

const RISKS: Readonly<Record<RiskKey, Wording>> = {
  read: {
    'de-AT': { title: 'Lesen', text: 'verändert nichts' },
    en: { title: 'Read', text: 'changes nothing' },
  },
  draft: {
    'de-AT': { title: 'Entwurf', text: 'bereitet vor und lässt sich zurücknehmen' },
    en: { title: 'Draft', text: 'prepares something and can be taken back' },
  },
  book: {
    'de-AT': { title: 'Buchen', text: 'schreibt in die Bücher; wartet auf Ihre Freigabe' },
    en: { title: 'Post', text: 'writes to the books; waits for your approval' },
  },
  irreversible: {
    'de-AT': { title: 'Nicht rückgängig', text: 'lässt sich nicht zurücknehmen; wartet auf Ihre Freigabe' },
    en: { title: 'Irreversible', text: 'cannot be taken back; waits for your approval' },
  },
};

export function describeRisk(risk: RiskKey, locale: Locale): ScopeText {
  return RISKS[risk][locale];
}
