/**
 * Agents and approvals in a real browser against the real server: the sign-in and consent pages of the authorization
 * server (German and English, light and dark, phone), a real OAuth flow with PKCE in the browser, an MCP client (the SDK the
 * repository uses elsewhere) that books through `journal.post`, the pending badge, the preview, approve and decline from the
 * keyboard, an approval a business rule refuses, the history, the connected-agents screen (scopes in words, activity with links,
 * the exact line to connect Claude Code), and revoking: the agent's next call fails. Its own server and database.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { COMBOS, captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, painted, saveScreenshot, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

const CLIENT_ID = 'marie-local-agent';
/** The consent page knows the client id only; from the first request on the program's own name counts. */
const CLIENT_NAME = 'Local agent';
const AGENT_NAME = 'marie-e2e-agent';

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let mcp: Client;
let accessToken = '';
let expenseId = '';

const base64url = (bytes: Buffer): string => bytes.toString('base64url');
const pkce = () => {
  const verifier = base64url(randomBytes(32));
  return { verifier, challenge: base64url(createHash('sha256').update(verifier).digest()) };
};

function authorizeUrl(challenge: string, scope = 'ledger:read ledger:write ledger:post'): string {
  const url = new URL(`${harness.origin}/oauth/auth`);
  for (const [key, value] of Object.entries({
    response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT, scope, resource: `${harness.origin}/mcp`, state: 'state-e2e', code_challenge: challenge, code_challenge_method: 'S256',
  })) url.searchParams.set(key, value);
  return url.href;
}

/**
 * The agent's own address that the browser is sent back to (a loopback address, any port, as Claude Code listens): a tiny
 * server here that answers "callback", so that the test can read the code from the address the browser ends up at.
 */
let callbackServer: Server;
let REDIRECT = '';
async function startCallbackServer(): Promise<void> {
  callbackServer = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>callback</title><p>callback</p>');
  });
  await new Promise<void>((resolve) => callbackServer.listen(0, '127.0.0.1', resolve));
  REDIRECT = `http://127.0.0.1:${(callbackServer.address() as AddressInfo).port}/callback`;
}

async function exchange(code: string, verifier: string): Promise<string> {
  const response = await fetch(`${harness.origin}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: CLIENT_ID, code_verifier: verifier, resource: `${harness.origin}/mcp` }).toString(),
  });
  const body = (await response.json()) as { access_token?: string };
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body.access_token as string;
}

type Locale = 'de-AT' | 'en';

/** The page of the authorization server in the language it is in now, and every other language and theme; afterwards back in German, light. */
async function captureOauth(target: Page, name: string, options: { languages?: boolean } = {}): Promise<void> {
  const select = async (locale: Locale): Promise<void> => {
    const link = target.getByRole('link', { name: locale === 'en' ? 'English' : 'Deutsch' });
    if ((await link.getAttribute('aria-current')) !== 'true') {
      await link.click();
    }
    await expect(target.locator('html')).toHaveAttribute('lang', locale);
  };
  for (const { locale, theme } of options.languages === false ? COMBOS.filter((combo) => combo.locale === 'de-AT') : COMBOS) {
    await target.emulateMedia({ colorScheme: theme });
    if (options.languages !== false) await select(locale);
    await painted(target);
    await saveScreenshot(target, `${locale}-${theme}`, name);
    await expectAccessible(target, `${name} (${locale}, ${theme})`, { coloursOnly: theme === 'dark' });
  }
  await target.emulateMedia({ colorScheme: 'light' });
  if (options.languages !== false) await select('de-AT');
}

/** One screenshot and the accessibility check of the page as it is now, without leaving the step (the second factor cannot change language). */
async function captureNow(target: Page, name: string, locale: Locale, theme: 'light' | 'dark'): Promise<void> {
  await target.emulateMedia({ colorScheme: theme });
  await painted(target);
  await saveScreenshot(target, `${locale}-${theme}`, name);
  await expectAccessible(target, `${name} (${locale}, ${theme})`);
}

const structured = (result: unknown): Record<string, any> => (result as { structuredContent: Record<string, any> }).structuredContent;

/** A draft the agent made through MCP; returns its id. */
async function agentDraft(description: string): Promise<string> {
  const booked = structured(
    await mcp.callTool({
      name: 'booking.record_expense',
      arguments: { paymentDate: '2026-04-15', paymentAccount: 'bank', description, lines: [{ accountId: expenseId, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] },
    }),
  );
  return booked['entry'].id as string;
}

/** The agent asks to post: held for a human. Returns the pending action's id. */
async function agentAsksToPost(entryId: string): Promise<string> {
  const held = structured(await mcp.callTool({ name: 'journal.post', arguments: { id: entryId } }));
  expect(held['status']).toBe('confirmation_required');
  return held['pendingActionId'] as string;
}

const tabsTo = async (target: Page, matches: (name: string) => boolean, limit = 80): Promise<void> => {
  const seen: string[] = [];
  for (let step = 0; step < limit; step += 1) {
    await target.keyboard.press('Tab');
    const name = await target.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (element === null || element === document.body) return '';
      return (element.getAttribute('aria-label') ?? (element as HTMLInputElement).labels?.[0]?.textContent ?? element.textContent ?? '').replace(/\s+/gu, ' ').trim();
    });
    seen.push(name.slice(0, 40));
    if (matches(name)) return;
  }
  throw new Error(`The keyboard never reached the element. It visited: ${seen.join(' | ')}`);
};

/** Elements that reach past the right edge of the window (empty: the page does not scroll sideways); scrolling boxes are skipped. */
const overflowing = (target: Page): Promise<string[]> =>
  target.evaluate(() => {
    const limit = window.innerWidth;
    const found: string[] = [];
    for (const element of Array.from(document.body.querySelectorAll('*'))) {
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.right <= limit + 0.5) continue;
      let scrolls = false;
      for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
        const overflow = getComputedStyle(parent).overflowX;
        if (overflow === 'auto' || overflow === 'scroll' || overflow === 'hidden') scrolls = true;
      }
      if (!scrolls) found.push(`${element.tagName.toLowerCase()}.${String(element.className).slice(0, 40)} right=${Math.round(rect.right)}`);
    }
    return found.slice(0, 8);
  });
const noOverflow = async (target: Page): Promise<boolean> => {
  const culprits = await overflowing(target);
  expect(culprits, 'elements past the right edge').toEqual([]);
  return target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
};

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  await startCallbackServer();
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: harness.origin });
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  expenseId = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;
});

test.afterAll(async () => {
  await mcp?.close().catch(() => undefined);
  await new Promise((resolve) => callbackServer.close(resolve));
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('the sign-in pages of the authorization server: German and English, light and dark, a phone, no inline style, a real flow', async ({ browser }) => {
  test.setTimeout(240_000);
  const fresh = await browser.newContext({ baseURL: harness.origin, locale: 'de-AT', colorScheme: 'light', viewport: { width: 1280, height: 800 } });
  const oauth = await fresh.newPage();
  const problems: string[] = [];
  const documents: Record<string, string>[] = [];
  oauth.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  oauth.on('response', (response) => {
    if (response.request().resourceType() === 'document' && response.url().includes('/oauth/interaction/')) documents.push(response.headers());
  });
  const { verifier, challenge } = pkce();

  await oauth.goto(authorizeUrl(challenge));
  await expect(oauth.getByRole('heading', { level: 1, name: 'Bei MARIE anmelden' })).toBeVisible();
  await expect(oauth.getByText(CLIENT_NAME)).toBeVisible();
  // Same-origin stylesheets only, nothing inline, a policy that allows nothing else.
  expect(await oauth.locator('style').count()).toBe(0);
  expect(await oauth.locator('[style]').count()).toBe(0);
  expect(await oauth.locator('link[rel=stylesheet]').evaluateAll((links) => links.map((link) => (link as HTMLLinkElement).getAttribute('href')))).toEqual(['/oauth/assets/tokens.css', '/oauth/assets/pages.css']);
  const csp = documents[0]?.['content-security-policy'] ?? '';
  expect(csp).toContain("style-src 'self'");
  expect(csp).toContain("default-src 'none'");
  expect(csp).not.toMatch(/unsafe|nonce/u);
  expect(documents[0]?.['x-frame-options']).toBe('DENY');
  expect(await oauth.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  await captureOauth(oauth, '60-oauth-login');

  await oauth.getByLabel('E-Mail-Adresse').fill(owner.email);
  await oauth.getByLabel('Passwort').fill(owner.password);
  await oauth.getByRole('button', { name: 'Weiter' }).click();
  await expect(oauth.getByRole('heading', { level: 1, name: 'Zweiter Faktor' })).toBeVisible();
  await captureNow(oauth, '61-oauth-second-factor', 'de-AT', 'light');
  await oauth.getByLabel('Code').fill('000000');
  await oauth.getByRole('button', { name: 'Anmelden' }).click();
  await expect(oauth.getByRole('alert')).toContainText('Der Code stimmt nicht');
  await oauth.getByLabel('Code').fill(harness.freshCode(owner.secret));
  await oauth.getByRole('button', { name: 'Anmelden' }).click();

  await expect(oauth.getByRole('heading', { level: 1, name: 'Zugriff erlauben?' })).toBeVisible();
  await expect(oauth.getByText('Muster Beratung')).toBeVisible();
  await expect(oauth.getByRole('checkbox', { name: /Buchhaltung ansehen/u })).toBeChecked();
  await expect(oauth.getByRole('checkbox', { name: /Buchungen festschreiben/u })).not.toBeChecked();
  // The words first; the commands behind a permission on demand.
  const postScope = oauth.locator('.scope', { hasText: 'Buchungen festschreiben' });
  await expect(postScope.getByText('journal.post')).toBeHidden();
  await postScope.locator('summary').click();
  await expect(postScope.getByText('journal.post')).toBeVisible();
  await postScope.locator('summary').click();
  await captureOauth(oauth, '62-oauth-consent');

  // A phone: the page fits, and stays accessible.
  await oauth.setViewportSize({ width: 360, height: 740 });
  expect(await noOverflow(oauth)).toBe(true);
  await saveScreenshot(oauth, 'de-AT-light', 'phone-62-oauth-consent');
  await expectAccessible(oauth, 'consent page on a phone');
  await oauth.setViewportSize({ width: 1280, height: 800 });

  await oauth.getByRole('checkbox', { name: /Konten und Entwürfe vorbereiten/u }).check();
  await oauth.getByRole('checkbox', { name: /Buchungen festschreiben/u }).check();
  await oauth.getByRole('button', { name: 'Erlauben' }).click();
  await oauth.waitForURL((url) => url.href.startsWith(`${REDIRECT}?`));
  const callback = new URL(oauth.url());
  expect(callback.searchParams.get('state')).toBe('state-e2e');
  accessToken = await exchange(callback.searchParams.get('code') as string, verifier);
  expect(problems.filter((text) => /content security policy|refused to/iu.test(text))).toEqual([]);
  await fresh.close();

  // The same pages in English, dark, from the browser's language; deny ends the flow with an error to the agent.
  const english = await browser.newContext({ baseURL: harness.origin, locale: 'en', colorScheme: 'dark', viewport: { width: 1280, height: 800 } });
  const enPage = await english.newPage();
  await enPage.goto(authorizeUrl(pkce().challenge, 'ledger:read'));
  await expect(enPage.getByRole('heading', { level: 1, name: 'Sign in to MARIE' })).toBeVisible();
  await enPage.getByLabel('E-mail address').fill(owner.email);
  await enPage.getByLabel('Password').fill(owner.password);
  await enPage.getByRole('button', { name: 'Continue' }).click();
  await expect(enPage.getByRole('heading', { level: 1, name: 'Second factor' })).toBeVisible();
  await captureNow(enPage, '61-oauth-second-factor', 'en', 'dark');
  await enPage.getByLabel('Code').fill(harness.freshCode(owner.secret));
  await enPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(enPage.getByRole('heading', { level: 1, name: 'Allow access?' })).toBeVisible();
  await expect(enPage.getByText('View the books')).toBeVisible();
  await enPage.getByRole('button', { name: 'Deny' }).click();
  await enPage.waitForURL((url) => url.href.startsWith(`${REDIRECT}?`));
  expect(new URL(enPage.url()).searchParams.get('error')).toBe('access_denied');
  await english.close();
});

test('an agent books through MCP: its posting waits, the navigation shows the count, the preview shows the entry', async () => {
  mcp = new Client({ name: 'marie-e2e-agent', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${harness.origin}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
  const tools = (await mcp.listTools()).tools.map((tool) => tool.name);
  expect(tools).toEqual(expect.arrayContaining(['journal.post', 'booking.record_expense', 'journal.list']));
  expect(tools).not.toContain('agent.list_grants');

  const entryId = await agentDraft('Papier Dezember');
  await agentAsksToPost(entryId);
  expect(structured(await mcp.callTool({ name: 'journal.get', arguments: { id: entryId } }))['status']).toBe('draft');

  await page.goto('/journal');
  const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
  await expect(nav.getByTestId('approvals-badge')).toContainText('1');
  await expect(nav.getByTestId('approvals-badge')).toContainText('1 offene Freigabe');
  await nav.getByRole('link', { name: /Freigaben/u }).click();
  await expect(page).toHaveURL(/\/approvals$/u);
  const card = page.locator('[data-pending-id]').first();
  await expect(card.getByRole('heading', { level: 2, name: 'Buchung festschreiben' })).toBeVisible();
  await expect(card).toContainText(AGENT_NAME);
  await expect(card).toContainText('im Auftrag von Maria Muster');
  const preview = card.getByRole('region', { name: 'Was geschehen würde' });
  await expect(preview).toContainText('Papier Dezember');
  await expect(preview.getByRole('table')).toContainText(/120,00\s€/u);
  await expect(preview.getByRole('table')).toContainText(/Vorsteuer|20 %/u);
  await card.getByText('Was der Agent genau gesendet hat (technisch)').click();
  await expect(card.locator('pre')).toContainText(`"id": "${entryId}"`);
  await captureScreen(page, '63-approvals-pending');

  await page.setViewportSize({ width: 360, height: 740 });
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-63-approvals-pending');
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('approve from the keyboard: the entry is posted, the focus moves on, the history says who and when', async () => {
  await page.goto('/approvals');
  await expect(page.locator('[data-pending-id]')).toHaveCount(1);
  const entryId = ((await owner.command<{ entries: { id: string; description: string }[] }>('journal.list', { status: 'draft' })).entries.find((entry) => entry.description === 'Papier Dezember') as { id: string }).id;
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await tabsTo(page, (name) => name.startsWith('Buchung festschreiben'));
  await page.keyboard.press('a');
  await expect(page.getByText('Freigegeben und ausgeführt: Buchung festschreiben.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Zur Buchung' })).toHaveAttribute('href', `/journal/${entryId}`);
  await expect(page.getByText('Keine offenen Freigaben')).toBeVisible();
  // Nothing is left to focus: the heading takes the focus, so the keyboard does not fall back to the top of the page.
  await expect(page.getByRole('heading', { level: 1, name: 'Freigaben' })).toBeFocused();
  expect((await owner.command<{ status: string }>('journal.get', { id: entryId })).status).toBe('posted');
  await expect(page.getByTestId('approvals-badge')).toHaveCount(0);

  // The history, reached with the keyboard.
  await tabsTo(page, (name) => name.startsWith('Offen'));
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(/tab=history/u);
  await expect(page.getByRole('tab', { name: 'Entschieden' })).toBeFocused();
  const table = page.getByRole('table', { name: 'Entschiedene Freigaben' });
  const row = table.getByRole('row').nth(1);
  await expect(row).toContainText('Buchung festschreiben');
  await expect(row).toContainText('Freigegeben');
  await expect(row).toContainText('Ihnen');
  await expect(row).toContainText(AGENT_NAME);
  await expect(row).toContainText(/\d{2}\.\d{2}\.\d{4}/u);
  await row.getByText('Buchung festschreiben').click();
  await expect(row.getByRole('region', { name: 'Was geschehen würde' })).toContainText('Papier Dezember');
  await captureScreen(page, '64-approvals-history');
});

test('decline: nothing is posted and the draft is gone, the history says declined', async () => {
  const entryId = await agentDraft('Toner');
  const pendingId = await agentAsksToPost(entryId);
  await page.goto('/approvals');
  const card = page.locator(`[data-pending-id="${pendingId}"]`);
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Ablehnen: Buchung festschreiben' }).click();
  await expect(card.getByRole('textbox', { name: 'Was soll der Agent anders machen? (freiwillig)' })).toBeFocused();
  await card.getByRole('button', { name: 'Ablehnen: Buchung festschreiben' }).click();
  await expect(page.getByText(/^Abgelehnt: Buchung festschreiben\. Der Entwurf der Buchung ist verworfen/u)).toBeVisible();
  await expect(card).toHaveCount(0);
  expect((await owner.command<{ entries: unknown[] }>('journal.list', { ids: [entryId] })).entries).toEqual([]);
  await page.getByRole('tab', { name: 'Entschieden' }).click();
  const table = page.getByRole('table', { name: 'Entschiedene Freigaben' });
  await expect(table.getByRole('row').nth(1)).toContainText('Abgelehnt');
  await expect(table.getByRole('row')).toHaveCount(3);
});

test('an approval that a business rule refuses stays pending and says why', async () => {
  const entryId = await agentDraft('Doppelt gebucht');
  const pendingId = await agentAsksToPost(entryId);
  // The agent takes its draft back in the meantime: its request can no longer be carried out. (A person doing so would close it.)
  await mcp.callTool({ name: 'journal.draft.discard', arguments: { id: entryId } });
  await page.goto('/approvals');
  const card = page.locator(`[data-pending-id="${pendingId}"]`);
  await card.getByRole('button', { name: 'Freigeben: Buchung festschreiben' }).click();
  const error = card.getByTestId('approval-error');
  await expect(error).toContainText('bleibt offen');
  await expect(card).toBeVisible();
  await expect(card.getByRole('button', { name: 'Freigeben: Buchung festschreiben' })).toBeEnabled();
  await captureScreen(page, '65-approvals-refused');
  await page.reload();
  await expect(page.locator(`[data-pending-id="${pendingId}"]`)).toBeVisible();
  await page.locator(`[data-pending-id="${pendingId}"]`).focus();
  await page.keyboard.press('d');
  await expect(page.getByRole('textbox', { name: 'Was soll der Agent anders machen? (freiwillig)' })).toBeFocused();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByText('Abgelehnt: Buchung festschreiben.')).toBeVisible();
});

test('connected agents: scopes in words, last use, activity with links, the line to connect Claude Code', async () => {
  await page.goto('/agents');
  await expect(page.getByRole('heading', { level: 1, name: 'Verbundene Agenten' })).toBeVisible();
  const grant = page.locator('[data-grant-id]').first();
  await expect(grant.getByRole('heading', { level: 2, name: AGENT_NAME })).toBeVisible();
  await expect(grant.getByText('Aktiv', { exact: true })).toBeVisible();
  await expect(grant.getByTestId('last-used')).toContainText(/Zuletzt benutzt: \d{2}\.\d{2}\.\d{4}/u);
  await expect(grant.getByText('Buchhaltung ansehen')).toHaveCount(0);
  await captureScreen(page, '66-agents-closed');
  await grant.getByRole('button', { name: AGENT_NAME, exact: true }).click();
  await expect(grant).toContainText(/Verbunden am/u);
  await expect(grant).toContainText(/Läuft ab am/u);
  await expect(grant).toContainText('Buchhaltung ansehen');
  await expect(grant).toContainText('Konten und Entwürfe vorbereiten');
  await expect(grant).toContainText('Buchungen festschreiben');
  await expect(grant.getByText('journal.post')).toBeHidden();
  await captureScreen(page, '66-agents-permissions');
  const post = grant.locator('[data-scope="ledger:post"]');
  await expect(post).toContainText(/\d+ von \d+ mit Freigabe/u);
  await post.getByText('Buchungen festschreiben').click();
  await post.getByText(/Befehle anzeigen/u).click();
  await expect(grant.getByText('journal.post')).toBeVisible();

  // What the agent did, linking to the entries it made.
  await grant.getByRole('button', { name: 'Aktivität anzeigen' }).click();
  const activity = grant.getByRole('table', { name: `Aktivität von ${AGENT_NAME}` });
  await expect(activity.getByText('journal.post').first()).toBeVisible();
  await expect(activity.getByText('booking.record_expense').first()).toBeVisible();
  await expect(activity.getByText('Von Ihnen freigegeben').first()).toBeVisible();
  const link = activity.getByRole('link', { name: 'Buchung ansehen' }).first();
  const href = (await link.getAttribute('href')) as string;
  expect(href).toMatch(/^\/journal\/[0-9a-f-]{36}$/u);

  // The line for Claude Code: the public address and the client id of this server.
  const expected = `claude mcp add --transport http --client-id ${CLIENT_ID} --callback-port 43111 marie ${harness.origin}/mcp`;
  await expect(page.getByRole('textbox', { name: 'Befehl zum Verbinden' })).toHaveValue(expected);
  await page.getByRole('button', { name: 'Zeile kopieren' }).click();
  await expect(page.getByText('Kopiert')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
  await captureScreen(page, '66-agents');

  await page.setViewportSize({ width: 360, height: 740 });
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-66-agents');
  await page.setViewportSize({ width: 1280, height: 800 });

  await link.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`, 'u'));
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/Buchung/u);
});

test('connected agents, keyboard only: the revoke dialog opens, closes with Escape, and ends access on request', async () => {
  await page.goto('/agents');
  await expect(page.locator('[data-grant-id]')).toHaveCount(1);
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await tabsTo(page, (name) => name === AGENT_NAME);
  await page.keyboard.press('Enter');
  await tabsTo(page, (name) => name === `Zugriff beenden: ${AGENT_NAME}`);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: `Zugriff von ${AGENT_NAME} beenden?` })).toBeVisible();
  await captureScreen(page, '67-agents-revoke-dialog', { fullPage: false });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  // The browser tells the page that the dialog closed a moment after it hides it; until then the page still holds it open and Enter on the button changes
  // nothing. The content leaves the document when the page knows (no person is that fast).
  await expect(page.getByText(`Zugriff von ${AGENT_NAME} beenden?`)).toHaveCount(0);
  await expect(page.getByRole('button', { name: `Zugriff beenden: ${AGENT_NAME}` })).toBeFocused();
  // The agent still works.
  expect(structured(await mcp.callTool({ name: 'account.list', arguments: {} }))['accounts']).toBeTruthy();

  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Zugriff beenden' }).click();
  await expect(page.getByText(`Der Zugriff von ${AGENT_NAME} wurde beendet.`)).toBeVisible();
  await expect(page.getByText('Noch kein Agent verbunden')).toBeVisible();

  // The agent's next call fails: through the SDK client and on the wire.
  await expect(mcp.callTool({ name: 'account.list', arguments: {} })).rejects.toThrow();
  const raw = await fetch(`${harness.origin}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  expect(raw.status).toBe(401);

  await page.getByRole('checkbox', { name: 'Beendete Zugänge anzeigen' }).check();
  const ended = page.locator('[data-grant-id]').first();
  await expect(ended.getByText('Beendet', { exact: true })).toBeVisible();
  await ended.getByRole('button', { name: AGENT_NAME, exact: true }).click();
  await expect(ended.getByRole('button', { name: 'Aktivität anzeigen' })).toBeVisible();
  await expect(ended.getByRole('button', { name: /Zugriff beenden/u })).toHaveCount(0);
  await captureScreen(page, '68-agents-ended');
});
