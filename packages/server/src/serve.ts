/**
 * The MARIE server: HTTP API with human sign-in (password and TOTP), sessions, first-run setup, file upload and
 * download, the MCP endpoint and OAuth authorization server for agents (on the same sign-in, with stored grants), and
 * the web build if configured.
 *
 *   pnpm db:migrate               (owner role, once and after every update)
 *   MARIE_SECRET_KEY=$(openssl rand -base64 32)   # once; keep it with the database backups
 *   MARIE_DATABASE_URL=postgres://marie_app:...@host/marie MARIE_SECRET_KEY=... pnpm server
 *
 * Configuration: environment variables, documented in .env.example. On a fresh database it prints a one-time setup
 * token (once, never again; a restart before the first user exists prints a new one).
 */
import { fileURLToPath } from 'node:url';
import { createDatabase, createPool, listBankFetchSchedule, listInquiryMailOrganizations } from '@marie/db';
import { DiskFileStore } from '@marie/storage-disk';
import { startBankFetch } from './bank-connection.js';
import { BankFetchSchedule } from './bank-fetch-schedule.js';
import { InquiryMailSchedule } from './inquiry-mail-schedule.js';
import { EcbFxRateSource } from './ecb-rates.js';
import { externalCalls } from './external-calls.js';
import { ExtractionJob } from './extraction-job.js';
import { readActiveRestore } from './backup-files.js';
import { stopPdfIsolation } from './pdf-isolation.js';
import { RestoreMaintenance } from './web/maintenance.js';
import { setupLink } from './setup-link.js';
import { ConfigError, ignoredExtractionVariables, readServeConfig } from './web/config.js';
import { SecretBox, SecretBoxError } from './web/secret-box.js';
import { startWebServer } from './web/server.js';
import { YaxiArchives } from './yaxi-archives.js';

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

let config;
try {
  config = readServeConfig(process.env, fileURLToPath(new URL('../../../', import.meta.url)));
} catch (error) {
  fail(error instanceof ConfigError ? error.message : String(error));
}
const settings = config as NonNullable<typeof config>;

let secrets: SecretBox;
try {
  secrets = SecretBox.fromEnvironment(process.env);
} catch (error) {
  fail(error instanceof SecretBoxError ? error.message : String(error));
  throw error;
}

// A restore from the web app (the backup worker): while it replaces the installation the server answers 503 and uses no database. If one is at that step
// when this process starts (the server was restarted in the middle of it), it stays in maintenance until the job ends, then ends too and is started again.
let drain: () => Promise<void> = async () => undefined;
const maintenance =
  settings.backupDirectory === undefined
    ? undefined
    : new RestoreMaintenance({ directory: settings.backupDirectory, quiesce: () => drain(), exit: (code) => process.exit(code), log: (line) => console.log(line) });
const activeRestore = settings.backupDirectory === undefined ? undefined : await readActiveRestore(settings.backupDirectory);
if (maintenance !== undefined && settings.backupDirectory !== undefined && activeRestore !== undefined) {
  const { startMaintenanceServer } = await import('./web/maintenance-server.js');
  await startMaintenanceServer({ directory: settings.backupDirectory, maintenance, state: activeRestore, host: settings.host, port: settings.port, log: (line) => console.log(line) });
  // Nothing below runs: the process ends when the restore ends.
  await new Promise<never>(() => undefined);
}

const fileStore = new DiskFileStore({ root: settings.fileDirectory });
try {
  await fileStore.ensureRoot();
} catch (error) {
  fail(`The file directory ${settings.fileDirectory} cannot be used: ${error instanceof Error ? error.message : String(error)}`);
}

const extraction = new ExtractionJob({ log: (line) => console.log(line), ocrDirectory: settings.ocrDirectory });
const yaxiArchives = settings.diagnosticsDirectory === undefined ? undefined : new YaxiArchives({ directory: settings.diagnosticsDirectory, log: (line) => console.warn(line) });
void yaxiArchives?.prune();
const bankFetch = startBankFetch(settings.bankFetch, (line) => console.warn(line), yaxiArchives);
const pool = createPool(settings.databaseUrl, { max: 10, applicationName: 'marie-server' });
const db = createDatabase(pool);
const app = await startWebServer({
  db,
  fileStore,
  storageDirectories: { files: settings.fileDirectory, diagnostics: settings.diagnosticsDirectory },
  secrets,
  host: settings.host,
  port: settings.port,
  ...(settings.publicOrigin !== undefined && { publicOrigin: settings.publicOrigin }),
  ...(settings.webDirectory !== undefined && { webDirectory: settings.webDirectory }),
  trustedProxies: settings.trustedProxies,
  maxFileBytes: settings.maxFileBytes,
  ...(settings.mailCaptureDirectory !== undefined && { mailCaptureDirectory: settings.mailCaptureDirectory }),
  mailAllowPrivateAddresses: settings.mailAllowPrivateAddresses,
  ...(settings.importDirectory !== undefined && { importDirectory: settings.importDirectory }),
  ...(settings.backupDirectory !== undefined && { backupDirectory: settings.backupDirectory, backupUploadMaxBytes: settings.backupUploadMaxBytes }),
  ...(settings.updateDirectory !== undefined && { updateDirectory: settings.updateDirectory }),
  ...(settings.installedVersion !== undefined && { installedVersion: settings.installedVersion }),
  ...(settings.releasesUrl !== undefined && { releasesUrl: settings.releasesUrl }),
  releaseCheckAutostart: true,
  ...(maintenance !== undefined && { restoreMaintenance: maintenance }),
  extraction,
  ...(bankFetch.setup !== undefined && { bankFetch: bankFetch.setup }),
  ...(settings.fxFetch && { fxRateSource: new EcbFxRateSource({ gate: externalCalls, log: (line) => console.warn(line) }) }),
  agents: {
    ...(settings.agentClientId !== undefined && { clientId: settings.agentClientId }),
    grantTtlSeconds: settings.agentGrantSeconds,
    ...(settings.agentDynamicRegistration && { dynamicClientRegistration: settings.agentRegistrationToken === undefined ? {} : { initialAccessToken: settings.agentRegistrationToken } }),
  },
  auth: { idleSeconds: settings.idleSeconds, absoluteSeconds: settings.absoluteSeconds, rememberSeconds: settings.rememberSeconds, issuer: settings.issuer },
  log: (line) => console.log(line),
}).catch(async (error: unknown) => {
  await pool.end();
  return fail(`Start-up failed: ${error instanceof Error ? error.message : String(error)}`);
});

// The scheduled fetch of bank transactions (ADR-0032, section 5): the list holds the connections of organizations that have a key only (migration 0051).
const bankFetchSchedule =
  bankFetch.setup === undefined
    ? undefined
    : new BankFetchSchedule({ executor: app.executor, list: () => listBankFetchSchedule(db), log: (line) => console.log(line) });
bankFetchSchedule?.start();

// The daily mail about inquiries (ADR-0048 section 6): organizations without mail settings are not in the list.
const inquiryMailSchedule = new InquiryMailSchedule({ executor: app.executor, list: () => listInquiryMailOrganizations(db), log: (line) => console.log(line) });
inquiryMailSchedule.start();

console.log(`MARIE is listening on ${app.origin}${settings.publicOrigin === undefined ? '' : ` (public origin ${settings.publicOrigin})`}`);
console.log(`Agents: MCP endpoint ${app.resourceUrl}, authorization server ${app.issuer} (client id ${settings.agentClientId ?? 'marie-local-agent'}${settings.agentDynamicRegistration ? ', dynamic client registration ON' : ''})`);
console.log((await extraction.textRecognition()) ? 'Text recognition for scans and photos: ready' : `Text recognition for scans and photos: off, no model files in ${settings.ocrDirectory} (pnpm ocr:models fetches them)`);
console.log(settings.importDirectory === undefined ? 'Import folder: none configured (set MARIE_IMPORT_DIR to import from another system in the web app)' : `Import folder: ${settings.importDirectory}`);
console.log(`Receipt files: ${settings.fileDirectory} (limit ${Math.floor(settings.maxFileBytes / 1024 / 1024)} MB per file)`);
if (settings.mailCaptureDirectory !== undefined) console.warn(`WARNING: MARIE_MAIL_CAPTURE_DIR is set: mails are written to ${settings.mailCaptureDirectory} and not sent.`);
if (settings.mailAllowPrivateAddresses) console.warn('Mail: private/local SMTP addresses are allowed (MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES=1).');
console.log(settings.fxFetch ? 'Exchange rates: fetched from the ECB reference rates when needed (MARIE_FX_FETCH=off switches this off)' : 'Exchange rates: fetching is off (MARIE_FX_FETCH=off); enter them with fx_rate.set');
console.log('Extraction: set up per organization in the web app (Einstellungen, Belegerkennung); nothing is read until an organization turns it on');
const ignoredExtraction = ignoredExtractionVariables(process.env);
if (ignoredExtraction.length > 0) {
  console.warn(`WARNING: ${ignoredExtraction.join(', ')} ${ignoredExtraction.length === 1 ? 'is' : 'are'} set and no longer read: extraction is set up per organization in the web app (Einstellungen, Belegerkennung).`);
}
(bankFetch.warning ? console.warn : console.log)(bankFetch.warning ? `WARNING: ${bankFetch.line}` : bankFetch.line);
if (bankFetch.ignoredVariables.length > 0) {
  console.warn(`WARNING: ${bankFetch.ignoredVariables.join(', ')} ${bankFetch.ignoredVariables.length === 1 ? 'is' : 'are'} set and ignored: the YAXI key is entered per organization under settings (bank fetch).`);
}
console.log(settings.webDirectory === undefined ? 'Web app: none configured (API only; set MARIE_WEB_DIR)' : `Web app: ${settings.webDirectory}`);
if (settings.publicOrigin === undefined && settings.host !== '127.0.0.1' && settings.host !== '::1') {
  console.warn('WARNING: MARIE_PUBLIC_ORIGIN is not set although the server listens beyond loopback. Without TLS, session cookies and passwords travel in the clear.');
}
if (app.setupToken !== undefined) {
  console.log('');
  console.log('FIRST-RUN SETUP. No user exists yet. Setup token (shown once, valid until the first user is confirmed):');
  console.log(`  ${app.setupToken}`);
  console.log('');
  console.log('Or open this link (it carries the token):');
  console.log(`  ${setupLink(settings.publicOrigin ?? app.origin, app.setupToken)}`);
  console.log('');
}

let poolEnded: Promise<void> | undefined;
const endPool = (): Promise<void> => (poolEnded ??= pool.end());
// What a restore asks of the server before it swaps the database: no background work, no connection.
drain = async () => {
  await Promise.all([bankFetchSchedule?.stop(), inquiryMailSchedule.stop()]);
  await app.quiesce();
  await stopPdfIsolation();
  await endPool();
};

let stopping = false;
function shutdown(): void {
  if (stopping) return;
  stopping = true;
  void Promise.all([bankFetchSchedule?.stop(), inquiryMailSchedule.stop()])
    .then(() => app.stop())
    .then(() => stopPdfIsolation())
    .then(() => endPool())
    .then(
      () => process.exit(0),
      (error: unknown) => {
        console.error('Shutdown failed:', error);
        process.exit(1);
      },
    );
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
