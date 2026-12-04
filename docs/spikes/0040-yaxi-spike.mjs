// Spike 0040: the YAXI client against its integration environment (demo banks only).
// Notes: docs/spikes/0040-yaxi-notes.md. Not part of the workspace and of no check:
// copy it to an empty folder outside the repository, `npm i routex-client routex-refresh-client`,
// then `node 0040-yaxi-spike.mjs <env-file>` with YAXI_KEY_ID and YAXI_SECRET (base64) of a
// key for the environment "Integration". It prints no secret, ticket, result token or
// connection data.
import { readFileSync } from "node:fs";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  RoutexClient, Result, Dialog, Redirect, RedirectHandle, Confirmation, Selection,
  AccountField,
} from "routex-client";
import { RoutexRefreshClient } from "routex-refresh-client";

const URL_BASE = new URL("https://integration.yaxi.tech/");
const FULL = "connection-2618f4b3-8a97-4aa4-9cda-3601c05982ec";
const NONE = "connection-a2c5b6e8-4646-4905-9853-ada53bf4a2b3";
const IBAN = "DE79000000000000000002"; // finds the demo bank in the search
const ACCT = "DE02120300000000202051"; // the demo account the Accounts service returns (currency is required too)

// ---- env + JWT helpers (secret, tickets, JWTs, connectionData never printed) ----
const envPath = process.argv[2];
if (!envPath) { console.error("usage: node spike.mjs <env-file>"); process.exit(2); }
const env = Object.fromEntries(readFileSync(envPath, "utf8").split("\n")
  .map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && l.includes("="))
  .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const KEY_ID = env.YAXI_KEY_ID, SECRET = Buffer.from(env.YAXI_SECRET ?? "", "base64");
if (!KEY_ID || !SECRET.length) { console.error("YAXI_KEY_ID / YAXI_SECRET missing"); process.exit(2); }

const b64u = (b) => Buffer.from(b).toString("base64url");
const sign = (s) => createHmac("sha256", SECRET).update(s).digest();
function issueTicket(service, data) {
  const id = randomUUID();
  const head = b64u(JSON.stringify({ typ: "JWT", alg: "HS256", kid: KEY_ID }));
  const body = b64u(JSON.stringify({
    data: { service, id, data: data ?? null },
    exp: Math.floor(Date.now() / 1000) + 600,
  }));
  const unsigned = `${head}.${body}`;
  return { id, jwt: `${unsigned}.${b64u(sign(unsigned))}` };
}
function verifyResult(jwt, ticketId) {
  const [h, p, s] = jwt.split(".");
  const want = sign(`${h}.${p}`), got = Buffer.from(s, "base64url");
  if (want.length !== got.length || !timingSafeEqual(want, got)) throw new Error("result JWT signature invalid");
  const payload = JSON.parse(Buffer.from(p, "base64url").toString());
  if (payload.data?.ticketId !== ticketId) throw new Error("ticketId mismatch");
  return payload.data.data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kind = (r) => r?.constructor?.name ?? typeof r;
const errStr = (e) => `${e?.constructor?.name ?? "Error"} code=${e?.code ?? "-"} msg=${String(e?.message ?? e).slice(0, 160)}`;
const log = (label, ...a) => console.log(`[${label}]`, ...a);
async function step(label, fn) {
  try { await fn(); } catch (e) { log(label, "ERROR", errStr(e)); }
}
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const keysOf = (arr) => [...new Set(arr.flatMap((o) => Object.keys(o)))].sort();

const client = new RoutexClient({ url: URL_BASE });
const creds = (userId, connectionId = FULL) => ({ connectionId, userId, password: "x" });

// Drive an interactive flow: start -> (dialog/redirect -> confirm)* -> Result. Records response types.
async function drive(svc, startOpts, { maxMs = 30000, onResp } = {}) {
  const seq = [];
  const t0 = Date.now();
  let r = await client[svc](startOpts);
  for (;;) {
    seq.push(kind(r) + (r instanceof Dialog ? `(${r.context ?? "-"}/${kind(r.input)})` : ""));
    onResp?.(r);
    if (r instanceof Result) return { result: r, seq };
    if (Date.now() - t0 > maxMs) { seq.push("TIMEOUT"); return { result: null, seq }; }
    const Svc = svc[0].toUpperCase() + svc.slice(1);
    if (r instanceof Dialog && r.input instanceof Confirmation) {
      if (r.input.pollingDelaySecs) await sleep(r.input.pollingDelaySecs * 1000);
      r = await client[`confirm${Svc}`]({ ticket: startOpts.ticket, context: r.input.context });
    } else if (r instanceof Dialog && r.input instanceof Selection) {
      r = await client[`respond${Svc}`]({ ticket: startOpts.ticket, context: r.input.context, response: r.input.options[0].key });
    } else if (r instanceof Redirect) {
      r = await client[`confirm${Svc}`]({ ticket: startOpts.ticket, context: r.context });
    } else { seq.push("STOP(unhandled)"); return { result: null, seq }; }
  }
}

const txTicket = (range) => issueTicket("Transactions", { account: { iban: ACCT, currency: "EUR" }, range });

// ---- state shared between steps ----
let entryRef = null;

await step("1 search/info", async () => {
  const t = issueTicket("Accounts", null);
  // search/info accept a ticket of any service (docs); an Accounts ticket is used.
  const res = await client.search({ ticket: t.jwt, filters: [{ term: IBAN }], ibanDetection: true, limit: 5 });
  log("1 search", "hits", res.length, "ids", res.map((c) => c.id).join(","));
  const i = await client.info(issueTicket("Accounts", null).jwt, FULL);
  const { id, displayName, credentials, userId, password, countries, bics, bankCodes, labels } = i;
  log("1 info", JSON.stringify({ id, displayName, credentials, userId, password, countries, bics, bankCodes, labels }), "keys", Object.keys(i).join(","));
});

await step("2 accounts", async () => {
  const t = issueTicket("Accounts", null);
  const { result, seq } = await drive("accounts", {
    credentials: creds("result"), ticket: t.jwt,
    fields: Object.values(AccountField),
  });
  log("2 accounts", "seq", seq.join(">"));
  if (!result) return;
  const data = verifyResult(result.jwt, t.id);
  log("2 accounts", "jwt verified; count", data.length, "keys", keysOf(data).join(","));
});

await step("3 balances", async () => {
  const t = issueTicket("Balances", null);
  const { result, seq } = await drive("balances", {
    credentials: creds("result"), ticket: t.jwt, account: { iban: ACCT, currency: "EUR" },
  });
  log("3 balances", "seq", seq.join(">"));
  if (!result) return;
  const data = verifyResult(result.jwt, t.id);
  log("3 balances", "top keys", Object.keys(data).join(","));
  const accs = data.balances ?? data;
  const list = Array.isArray(accs) ? accs : [accs];
  for (const a of list) {
    const bals = a.balances ?? [];
    log("3 balances", "entry keys", Object.keys(a).join(","), "balance keys", keysOf(bals).join(","), "types", bals.map((b) => b.balanceType).join(","));
  }
});

await step("4 transactions", async () => {
  const t = txTicket({ from: daysAgo(120) });
  const { result, seq } = await drive("transactions", { credentials: creds("result"), ticket: t.jwt });
  log("4 tx", "seq", seq.join(">"));
  if (!result) return;
  const tx = verifyResult(result.jwt, t.id);
  log("4 tx", "jwt verified; connectionData", result.connectionData ? `present(${result.connectionData.length}B)` : "absent",
    "session", result.session ? `present(${result.session.length}B)` : "absent");
  if (!Array.isArray(tx)) { log("4 tx", "payload not an array:", typeof tx); return; }
  const n = tx.length;
  log("4 tx", "count", n);
  if (!n) return;
  const bd = tx.map((x) => x.bookingDate).filter(Boolean).sort();
  log("4 tx", "bookingDate min/max", bd[0], bd[bd.length - 1], "(with date:", bd.length, ")");
  const share = {};
  for (const k of keysOf(tx)) share[k] = `${Math.round((100 * tx.filter((x) => x[k] != null).length) / n)}%`;
  log("4 tx", "field share", JSON.stringify(share));
  log("4 tx", "status values", JSON.stringify([...new Set(tx.map((x) => x.status))]));
  for (const f of ["entryReference", "accountServicerReference"]) {
    const v = tx.map((x) => x[f]).filter((x) => x != null);
    log("4 tx", f, "present", v.length, "/", n, "unique", new Set(v).size);
  }
  const amt = tx.map((x) => Number(x.amount?.amount));
  log("4 tx", "amount sign: negative", amt.filter((a) => a < 0).length, "positive", amt.filter((a) => a > 0).length,
    "zero", amt.filter((a) => a === 0).length, "type", typeof tx[0].amount?.amount, "currencies", JSON.stringify([...new Set(tx.map((x) => x.amount?.currency))]));
  // a second fetch: are the references stable between calls? (needed to recognise a transaction again)
  const t2 = txTicket({ from: daysAgo(120) });
  const again = await drive("transactions", { credentials: creds("result"), ticket: t2.jwt });
  if (again.result) {
    const tx2 = verifyResult(again.result.jwt, t2.id);
    const a = new Set(tx.map((x) => x.entryReference)), b2 = new Set(tx2.map((x) => x.entryReference));
    log("4 tx", "second fetch count", tx2.length, "references of the first found again", [...a].filter((x) => b2.has(x)).length, "/", a.size);
  }
  const key = (x) => [x.bookingDate, x.amount?.amount, x.creditor?.iban, x.debtor?.iban, (x.remittanceInformation ?? []).join("|")].join("#");
  log("4 tx", "rows identical in date, amount, parties and text:", n - new Set(tx.map(key)).size);
  // choose a reference from the middle for the delta step
  const withRef = tx.filter((x) => x.entryReference);
  if (withRef.length) entryRef = withRef[Math.floor(withRef.length / 2)].entryReference;
});

for (const u of ["confirmation", "poll5"]) {
  await step(`5 ${u}`, async () => {
    const t = txTicket({ from: daysAgo(30) });
    const t0 = Date.now();
    const { result, seq } = await drive("transactions", { credentials: creds(u), ticket: t.jwt }, {
      maxMs: 30000,
      onResp: (r) => { if (r instanceof Dialog && r.input instanceof Confirmation) log(`5 ${u}`, `+${Date.now() - t0}ms Dialog pollingDelaySecs=${r.input.pollingDelaySecs ?? "none"} context=${r.context ?? "-"} msg=${r.message ? "yes" : "no"}`); },
    });
    log(`5 ${u}`, "seq", seq.join(">"), `total ${Date.now() - t0}ms`);
    if (result) log(`5 ${u}`, "tx count", verifyResult(result.jwt, t.id).length);
  });
}

await step("6 redirect", async () => {
  try { client.setRedirectUri("http://127.0.0.1:3940/bank/return"); log("6 redirect", "setRedirectUri accepted (sync, no validation)"); }
  catch (e) { log("6 redirect", "setRedirectUri REJECTED", errStr(e)); return; }
  const t = txTicket({ from: daysAgo(30) });
  const first = await client.transactions({ credentials: { connectionId: NONE }, ticket: t.jwt });
  log("6 redirect", "first response", kind(first));
  if (first instanceof Redirect) {
    log("6 redirect", "redirect url host", first.url.host, "path-length", first.url.pathname.length);
    let next = await client.confirmTransactions({ ticket: t.jwt, context: first.context });
    for (let i = 0; i < 5; i++) {
      log("6 redirect", "after confirm", kind(next), next instanceof Dialog ? `context=${next.context} input=${kind(next.input)} delay=${next.input.pollingDelaySecs ?? "none"}` : "");
      if (!(next instanceof Dialog && next.input instanceof Confirmation)) break;
      await sleep((next.input.pollingDelaySecs ?? 1) * 1000);
      next = await client.confirmTransactions({ ticket: t.jwt, context: next.input.context });
    }
    if (next instanceof Result) log("6 redirect", "tx count", verifyResult(next.jwt, t.id).length);
  } else if (first instanceof RedirectHandle) {
    log("6 redirect", "got RedirectHandle (handle length", first.handle.length, ")");
  }
});

let connectionData = null;
await step("7 recurring", async () => {
  const t = txTicket({ from: daysAgo(30) });
  const { result, seq } = await drive("transactions", { credentials: creds("result"), ticket: t.jwt, recurringConsents: true });
  log("7 recurring", "interactive seq", seq.join(">"));
  if (!result) return;
  connectionData = result.connectionData;
  log("7 recurring", "connectionData", connectionData ? `present(${connectionData.length}B)` : "ABSENT", "count", verifyResult(result.jwt, t.id).length);
});
await step("7 refresh", async () => {
  if (!connectionData) { log("7 refresh", "skipped, no connectionData"); return; }
  const rc = new RoutexRefreshClient({ url: URL_BASE });
  for (let i = 1; i <= 6; i++) {
    try {
      const t = txTicket({ from: daysAgo(30) });
      const r = await rc.transactions({ ticket: t.jwt, connectionData });
      if (r.connectionData) connectionData = r.connectionData; // keep refreshed data
      log("7 refresh", `#${i}`, "ok count", r.result?.length ?? null, "newConnectionData", r.connectionData ? "yes" : "no");
    } catch (e) { log("7 refresh", `#${i}`, "ERROR", errStr(e)); }
  }
  try {
    const t = txTicket({ from: daysAgo(120) });
    const r = await rc.transactions({ ticket: t.jwt, connectionData });
    log("7 refresh", "120d", "ok count", r.result?.length ?? null);
  } catch (e) { log("7 refresh", "120d", "ERROR", errStr(e)); }
});

await step("8 delta", async () => {
  if (!entryRef) { log("8 delta", "skipped, no entryReference from step 4"); return; }
  const t = txTicket({ reference: entryRef });
  const { result, seq } = await drive("transactions", { credentials: creds("result"), ticket: t.jwt });
  log("8 delta", "seq", seq.join(">"));
  if (result) log("8 delta", "count", verifyResult(result.jwt, t.id)?.length);
});
log("done", "");
