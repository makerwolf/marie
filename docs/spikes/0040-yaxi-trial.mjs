// Spike 0040, second part: the trial that ADR-0032 (section 0) asks for, with a REAL account.
// The account holder runs it in their own terminal and confirms at the bank themselves.
//
// It prints structure, counts and shares only: no amount, name, IBAN (last four characters at most),
// remittance text, secret, ticket, result token or session. It asks for a one-time consent (no
// recurring one) and keeps no connection data. With --state-dir it writes one file per run with
// hashes and references of the entries, to compare the references on another day; that file is
// personal data and belongs under private/.
//
// Not part of the workspace and of no check. Set-up (the folder is ignored by git):
//   mkdir -p .tools/yaxi-trial && cp docs/spikes/0040-yaxi-trial.mjs .tools/yaxi-trial/
//   cd .tools/yaxi-trial && npm init -y >/dev/null && npm i routex-client@0.9.0
// Run (from .tools/yaxi-trial; a key for the environment "Production" in the env file):
//   node 0040-yaxi-trial.mjs --env ../../private/yaxi-prod.env --bank "<name of the bank>" \
//     --state-dir ../../private/yaxi-trial [--camt <camt.053 file> ...] [--days 30]
// Further options: --connection <id> (when the search finds several), --account-last4 <NNNN>,
// --marie <repository root> (for --camt; default ../..), --integration (demo bank, no real data),
// --no-browser (follow the redirect without a browser; works for the demo bank only),
// --recurring (ask the bank ONCE for a recurring consent and use it for the two further calls, as a
// server would; the consent stays at the bank for up to 180 days or until you revoke it in the online
// banking, but this script throws its connection data away when it ends, so nothing can use it).
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { createHmac, createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import {
  RoutexClient, Result, Dialog, Redirect, RedirectHandle, Confirmation, Selection, Field, AccountField,
} from "routex-client";

// ---- arguments ----
const args = { camt: [] };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === "--integration" || a === "--no-browser" || a === "--recurring") args[a.slice(2)] = true;
  else if (a === "--camt") args.camt.push(process.argv[++i]);
  else if (a.startsWith("--")) args[a.slice(2)] = process.argv[++i];
  else { console.error("unknown argument", a); process.exit(2); }
}
if (!args.env || (!args.bank && !args.connection)) {
  console.error("usage: node 0040-yaxi-trial.mjs --env <file> --bank <name> [--connection <id>] [--account-last4 NNNN] [--days 30] [--camt <file>]... [--state-dir <dir>] [--marie <repo>] [--recurring] [--integration] [--no-browser]");
  process.exit(2);
}
const DAYS = Number(args.days ?? 30);
if (!Number.isInteger(DAYS) || DAYS < 1 || DAYS > 89) { console.error("--days must be 1 to 89 (older entries need another confirmation)"); process.exit(2); }

const env = Object.fromEntries(readFileSync(args.env, "utf8").split("\n")
  .map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && l.includes("="))
  .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const KEY_ID = env.YAXI_KEY_ID, SECRET = Buffer.from(env.YAXI_SECRET ?? "", "base64");
if (!KEY_ID || !SECRET.length) { console.error("YAXI_KEY_ID / YAXI_SECRET missing in the env file"); process.exit(2); }

// ---- helpers ----
const say = (...a) => console.log(...a);
const b64u = (b) => Buffer.from(b).toString("base64url");
const sign = (s) => createHmac("sha256", SECRET).update(s).digest();
function issueTicket(service, data) {
  const id = randomUUID();
  const head = b64u(JSON.stringify({ typ: "JWT", alg: "HS256", kid: KEY_ID }));
  // 14 minutes: the person needs time at the bank; the service allows 15 at most
  const body = b64u(JSON.stringify({ data: { service, id, data: data ?? null }, exp: Math.floor(Date.now() / 1000) + 14 * 60 }));
  return { id, jwt: `${head}.${body}.${b64u(sign(`${head}.${body}`))}` };
}
function verifyResult(jwt, ticketId) {
  const [h, p, s] = jwt.split(".");
  const want = sign(`${h}.${p}`), got = Buffer.from(s, "base64url");
  if (want.length !== got.length || !timingSafeEqual(want, got)) throw new Error("the signature of the result is invalid");
  const payload = JSON.parse(Buffer.from(p, "base64url").toString());
  if (payload.data?.ticketId !== ticketId) throw new Error("the result belongs to another ticket");
  return payload.data.data;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const pct = (n, of) => (of ? `${Math.round((100 * n) / of)} % (${n} of ${of})` : "- (0 of 0)");
const norm = (s) => (s ?? "").replace(/\s+/g, " ").trim().toUpperCase();
const squash = (s) => norm(s).replace(/[^A-Z0-9]/g, "");
const isoDaysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
/** A decimal string ("-19.99") as signed minor units, without floating point. */
function minor(text) {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(text).trim());
  if (!m) return NaN;
  return (m[1] ? -1 : 1) * (Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0")));
}
const errText = (e) => `${e?.constructor?.name ?? "Error"}${e?.code ? ` code=${e.code}` : ""}: ${String(e?.message ?? e).slice(0, 200)}`;

const rl = createInterface({ input: process.stdin, output: process.stdout });
const client = args.integration ? new RoutexClient({ url: new URL("https://integration.yaxi.tech/") }) : new RoutexClient();
say(`Environment: ${args.integration ? "integration (demo banks)" : "PRODUCTION (real banks)"}`);

// ---- the return address of the redirect: a page on this computer ----
let returned = false;
const server = createServer((req, res) => {
  if (req.url?.startsWith("/return")) returned = true;
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
  res.end("Done. You can close this tab and go back to the terminal.");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const RETURN = `http://127.0.0.1:${server.address().port}/return`;
client.setRedirectUri(RETURN);

async function sendToBank(url) {
  if (args["no-browser"]) { await fetch(url); return; }
  if (url.protocol !== "https:") throw new Error("the redirect is not an https address");
  say(`  Opening the bank's page in your browser (host ${url.host}). Confirm there, then come back.`);
  await new Promise((done) => execFile("open", [url.toString()], () => done()));
}

/** Says where and when a service failed; the trace id means something to YAXI's support only. */
function failed(e, svc, steps, started) {
  const trace = client.traceId();
  say(`  ${svc}: ${steps.join(" > ") || "first call"} > FAILED after ${Math.round((Date.now() - started) / 1000)} s${e?.userMessage ? `; the bank says: ${e.userMessage}` : ""}${trace ? `; trace ${Buffer.from(trace).toString("hex")}` : ""}`);
  return e;
}

/** Runs one service to its result: redirect, confirmation, selection and input are handled; 12 minutes at most. */
async function run(svc, options) {
  const Svc = svc[0].toUpperCase() + svc.slice(1);
  const steps = [];
  const deadline = Date.now() + 12 * 60 * 1000;
  const started = Date.now();
  let r;
  try { r = await client[svc](options); } catch (e) { throw failed(e, svc, steps, started); }
  const next = async (method, opts) => { try { return await client[method](opts); } catch (e) { throw failed(e, svc, steps, started); } };
  for (;;) {
    if (r instanceof Result) { say(`  ${svc}: ${steps.join(" > ") || "no step needed"} > result (${Math.round((Date.now() - started) / 1000)} s)`); return r; }
    if (Date.now() > deadline) throw new Error(`${svc}: gave up after 12 minutes (${steps.join(" > ")})`);
    if (r instanceof RedirectHandle) {
      steps.push("redirect");
      const url = await client.registerRedirectUri({ ticket: options.ticket, handle: r.handle, redirectUri: RETURN });
      returned = false; await sendToBank(url);
      r = await next(`confirm${Svc}`, { ticket: options.ticket, context: r.context });
    } else if (r instanceof Redirect) {
      steps.push("redirect");
      returned = false; await sendToBank(r.url);
      r = await next(`confirm${Svc}`, { ticket: options.ticket, context: r.context });
    } else if (r instanceof Dialog && r.input instanceof Confirmation) {
      if (steps.at(-1)?.startsWith("wait")) steps[steps.length - 1] = `wait x${Number(steps.at(-1).split("x")[1] ?? 1) + 1}`;
      else { steps.push("wait"); if (r.message) say(`  The bank says: ${r.message}`); }
      if (r.input.pollingDelaySecs) await sleep(Math.max(1, r.input.pollingDelaySecs) * 1000);
      else if (r.context === "REDIRECT") { while (!returned && Date.now() < deadline) await sleep(1000); returned = false; }
      else await rl.question("  Press Enter when you have confirmed at the bank. ");
      r = await next(`confirm${Svc}`, { ticket: options.ticket, context: r.input.context });
    } else if (r instanceof Dialog && r.input instanceof Selection) {
      steps.push("selection");
      if (r.message) say(`  The bank says: ${r.message}`);
      r.input.options.forEach((o, i) => say(`    ${i + 1}) ${o.label}`));
      const n = Number(await rl.question("  Number of your choice: "));
      const choice = r.input.options[n - 1];
      if (!choice) throw new Error("no such choice");
      r = await next(`respond${Svc}`, { ticket: options.ticket, context: r.input.context, response: choice.key });
    } else if (r instanceof Dialog && r.input instanceof Field) {
      steps.push("input");
      if (r.message) say(`  The bank says: ${r.message}`);
      if (r.image) say("  (The bank also sent an image, which this script cannot show.)");
      const value = await rl.question("  Your input (it goes to the bank through the encrypted channel, nowhere else): ");
      r = await next(`respond${Svc}`, { ticket: options.ticket, context: r.input.context, response: value });
    } else throw new Error(`${svc}: a response this script does not know`);
  }
}

try {
  // ---- the camt files, read with MARIE's own parser, before anything goes to the bank ----
  const camtEntries = [];
  let camtIban = null;
  if (args.camt.length) {
    const marie = resolve(args.marie ?? "../..");
    const { parseCamt053 } = await import(pathToFileURL(join(marie, "packages/bank/dist/index.js")).href);
    for (const file of args.camt) for (const st of parseCamt053(readFileSync(file))) { camtIban ??= st.accountIban; camtEntries.push(...st.entries); }
    say(`camt file(s) read: ${camtEntries.length} entries on ${new Set(camtEntries.map((e) => e.bookingDate)).size} booking day(s)`);
  }
  if (args["state-dir"]) mkdirSync(args["state-dir"], { recursive: true });

  // ---- 1. the bank ----
  let connectionId = args.connection;
  if (!connectionId) {
    const found = await client.search({ ticket: issueTicket("Accounts").jwt, filters: args.bank.split(/\s+/).map((term) => ({ term })), ibanDetection: false, limit: 20 });
    say(`\n1. Search "${args.bank}": ${found.length} connection(s)`);
    for (const c of found) {
      const model = Object.entries(c.credentials ?? {}).filter(([, v]) => v).map(([k]) => k).join("+") || "?";
      say(`   ${c.displayName} | countries ${(c.countries ?? []).join(",") || "-"} | credentials ${model} | labels ${(c.labels ?? []).join(",") || "-"} | --connection ${c.id}`);
    }
    if (found.length !== 1) { say(found.length ? "   Several found: run again with --connection <id> of the right one." : "   Nothing found: the bank is not reachable through YAXI under this name."); process.exitCode = found.length ? 2 : 3; throw null; }
    connectionId = found[0].id;
  }
  const info = await client.info(issueTicket("Accounts").jwt, connectionId);
  const model = info.credentials ?? {};
  say(`   Using: ${info.displayName}; credentials model ${JSON.stringify(model)}; labels ${(info.labels ?? []).join(",") || "-"}`);
  const credentials = { connectionId };
  if (!model.none) {
    say("   This bank is not a redirect bank: it wants a user id (and maybe a password) typed into the application.");
    say("   ADR-0032 would not offer such a bank. The trial stops here; nothing was sent to the bank.");
    process.exitCode = 4; throw null;
  }

  // ---- 2. accounts ----
  say("\n2. Accounts");
  const tA = issueTicket("Accounts");
  const rA = await run("accounts", { credentials, ticket: tA.jwt, fields: Object.values(AccountField), ...(args.recurring ? { recurringConsents: true } : {}) });
  let session = rA.session;
  // with --recurring the further calls use the connection data of the consent instead of asking the bank again
  let connectionData = args.recurring ? rA.connectionData : undefined;
  if (args.recurring) say(`   recurring consent asked for; connection data ${connectionData ? "received" : "NOT received"}`);
  const access = () => (connectionData ? { connectionData, session } : { credentials, session, ...(args.recurring ? { recurringConsents: true } : {}) });
  const call = async (svc, options) => {
    try { const r = await run(svc, { ...access(), ...options }); if (args.recurring && r.connectionData) connectionData = r.connectionData; session = r.session ?? session; return r; }
    catch (e) {
      if (!connectionData || !["InterruptErrorException", "UnauthorizedException"].includes(e?.constructor?.name)) throw e;
      say(`   ${svc}: the consent did not carry this call (${e.constructor.name}); asking the bank again`);
      connectionData = undefined;
      const r = await run(svc, { ...access(), ...options }); if (args.recurring && r.connectionData) connectionData = r.connectionData; session = r.session ?? session; return r;
    }
  };
  const accounts = verifyResult(rA.jwt, tA.id);
  say(`   ${accounts.length} account(s); fields: ${[...new Set(accounts.flatMap((a) => Object.keys(a)))].sort().join(", ")}`);
  accounts.forEach((a, i) => say(`   ${i + 1}) IBAN ...${String(a.iban ?? "").slice(-4)} ${a.currency ?? "(no currency)"}${a.type ? ` type ${a.type}` : ""}`));

  let account = accounts.length === 1 ? accounts[0] : undefined;
  if (args["account-last4"]) account = accounts.find((a) => String(a.iban ?? "").endsWith(args["account-last4"]));
  else if (camtIban) account = accounts.find((a) => squash(a.iban) === squash(camtIban)) ?? account;
  if (!account) { say("   Which account? Run again with --account-last4 <NNNN>."); process.exitCode = 2; throw null; }
  if (camtIban) say(`   The camt file's account is the chosen account: ${squash(account.iban) === squash(camtIban) ? "yes" : "NO"}`);
  const acct = { iban: account.iban, currency: account.currency ?? "EUR" };

  // ---- 3. transactions ----
  say(`\n3. Transactions of the last ${DAYS} days`);
  const tT = issueTicket("Transactions", { account: acct, range: { from: isoDaysAgo(DAYS) } });
  const rT = await call("transactions", { ticket: tT.jwt });
  const tx = verifyResult(rT.jwt, tT.id);
  const n = tx.length;
  say(`   ${n} entries`);
  const party = (x) => (minor(x.amount?.amount) < 0 ? x.creditor : x.debtor) ?? {};
  const text = (x) => (x.remittanceInformation ?? []).join(" ");
  const content = (x) => sha(x.bookingDate, x.amount?.amount, x.amount?.currency, squash(party(x).iban), norm(text(x)));
  if (n) {
    const dates = tx.map((x) => x.bookingDate).filter(Boolean).sort();
    say(`   booking dates ${dates[0]} to ${dates.at(-1)}; without a booking date: ${n - dates.length}`);
    const fields = [...new Set(tx.flatMap((x) => Object.keys(x)))].sort();
    say("   share of entries that carry a field:");
    for (const f of fields) say(`     ${f}: ${pct(tx.filter((x) => x[f] != null && !(Array.isArray(x[f]) && !x[f].length)).length, n)}`);
    const count = (list) => Object.entries(list.reduce((m, v) => ({ ...m, [v]: (m[v] ?? 0) + 1 }), {})).map(([k, v]) => `${k} ${v}`).join(", ");
    say(`   status: ${count(tx.map((x) => String(x.status)))}`);
    say(`   entries booked today: ${tx.filter((x) => x.bookingDate === new Date().toLocaleDateString("sv")).length}; value date after booking date: ${tx.filter((x) => x.valueDate && x.bookingDate && x.valueDate > x.bookingDate).length}`);
    say(`   currencies: ${count(tx.map((x) => String(x.amount?.currency)))}; amounts that are not a decimal with two places: ${tx.filter((x) => Number.isNaN(minor(x.amount?.amount))).length}`);
    say(`   money in ${tx.filter((x) => minor(x.amount?.amount) > 0).length}, money out ${tx.filter((x) => minor(x.amount?.amount) < 0).length}, zero ${tx.filter((x) => minor(x.amount?.amount) === 0).length}`);
    const refs = tx.map((x) => x.entryReference).filter((v) => v != null);
    say(`   entryReference: ${pct(refs.length, n)}, distinct ${new Set(refs).size}; shape ${[...new Set(refs.map((v) => String(v).replace(/[A-Za-z]/g, "a").replace(/\d/g, "9").slice(0, 16)))].slice(0, 4).join(" | ")}`);
    const asr = tx.map((x) => x.accountServicerReference).filter((v) => v != null);
    say(`   accountServicerReference: ${pct(asr.length, n)}, distinct ${new Set(asr).size}`);
    say(`   counterparty with IBAN ${pct(tx.filter((x) => party(x).iban).length, n)}, with name ${pct(tx.filter((x) => party(x).name).length, n)}; with remittance text ${pct(tx.filter((x) => norm(text(x))).length, n)}`);
    say(`   batches: ${tx.filter((x) => x.batch != null).length}; reversals: ${tx.filter((x) => x.reversal).length}; with an original amount in another currency: ${tx.filter((x) => x.originalAmount != null).length}`);
    say(`   entries that equal another one in date, amount, counterparty IBAN and text: ${n - new Set(tx.map(content)).size}`);
  }

  // ---- 4. references on another day ----
  if (args["state-dir"]) {
    say("\n4. References compared with earlier runs");
    const seen = new Map();
    const mine = tx.filter((x) => x.status === "Booked" || x.status === "BOOKED").map((x) => {
      const c = content(x), pos = seen.get(c) ?? 0; seen.set(c, pos + 1);
      return { date: x.bookingDate, key: sha(c, pos), ref: x.entryReference == null ? null : sha(String(x.entryReference)) };
    });
    const today = new Date().toISOString().slice(0, 10);
    const earlier = readdirSync(args["state-dir"]).filter((f) => /^run-\d{4}-\d{2}-\d{2}T.*\.json$/.test(f)).sort();
    for (const f of earlier) {
      const old = JSON.parse(readFileSync(join(args["state-dir"], f), "utf8"));
      const byKey = new Map(old.entries.map((e) => [e.key, e]));
      const both = mine.filter((e) => byKey.has(e.key));
      const sameRef = both.filter((e) => e.ref !== null && e.ref === byKey.get(e.key).ref).length;
      const from = mine.map((e) => e.date).sort()[0];
      const gone = old.entries.filter((e) => e.date >= from && e.date < old.day && !mine.some((m) => m.key === e.key)).length;
      say(`   run of ${old.day}${old.day === today ? " (the same day: says little)" : ""}: booked entries in both ${both.length}, with the same reference ${pct(sameRef, both.length)}; entries of then that are not there now: ${gone}`);
    }
    if (!earlier.length) say("   No earlier run. Run again on another day to see whether the references stay.");
    const file = join(args["state-dir"], `run-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    writeFileSync(file, JSON.stringify({ day: today, entries: mine }), { mode: 0o600 });
    say(`   Kept ${mine.length} hashed entries in ${file}`);
  }

  // ---- 5. against the camt.053 file of the same day(s) ----
  if (camtEntries.length) {
    say("\n5. Compared with the camt.053 file(s)");
    const days = new Set(camtEntries.map((e) => e.bookingDate));
    const fetched = tx.filter((x) => days.has(x.bookingDate));
    const booked = fetched.filter((x) => x.status === "Booked" || x.status === "BOOKED");
    say(`   booking days in the file(s): ${days.size}; entries in the file(s) ${camtEntries.length}; fetched for those days ${fetched.length}, of them booked ${booked.length}`);
    const multiset = (list) => list.map(String).sort().join(",");
    say(`   the same amounts on the same days: ${multiset(camtEntries.map((e) => `${e.bookingDate}:${e.amount}`)) === multiset(booked.map((x) => `${x.bookingDate}:${minor(x.amount?.amount)}`)) ? "yes" : "NO"}`);
    // pair: date + amount + counterparty IBAN first, then date + amount
    const left = [...camtEntries], pairs = [];
    for (const pass of [(e, x) => squash(e.counterpartyIban) !== "" && squash(e.counterpartyIban) === squash(party(x).iban), () => true]) {
      for (const x of booked.filter((b) => !pairs.some((p) => p.x === b))) {
        const i = left.findIndex((e) => e.bookingDate === x.bookingDate && e.amount === minor(x.amount?.amount) && pass(e, x));
        if (i >= 0) pairs.push({ e: left.splice(i, 1)[0], x });
      }
    }
    const p = pairs.length;
    say(`   paired ${p}; only in the file ${left.length}; only fetched ${booked.length - p}`);
    if (p) {
      const strings = (o) => (o == null ? [] : typeof o === "object" ? Object.values(o).flatMap(strings) : [String(o)]);
      say(`   of the pairs:`);
      say(`     value date equal: ${pct(pairs.filter(({ e, x }) => (e.valueDate ?? null) === (x.valueDate ?? null)).length, p)}`);
      say(`     counterparty IBAN equal: ${pct(pairs.filter(({ e, x }) => squash(e.counterpartyIban) === squash(party(x).iban)).length, p)} (file has one: ${pairs.filter(({ e }) => e.counterpartyIban).length}, fetch has one: ${pairs.filter(({ x }) => party(x).iban).length})`);
      say(`     counterparty name equal: ${pct(pairs.filter(({ e, x }) => norm(e.counterpartyName) === norm(party(x).name)).length, p)}`);
      say(`     remittance text equal: ${pct(pairs.filter(({ e, x }) => norm(e.remittance) === norm(text(x))).length, p)}`);
      say(`     equal without spaces and punctuation: ${pct(pairs.filter(({ e, x }) => squash(e.remittance) === squash(text(x))).length, p)}`);
      say(`     one text contains the other: ${pct(pairs.filter(({ e, x }) => { const a = squash(e.remittance), b = squash(text(x)); return a !== "" && b !== "" && (a.includes(b) || b.includes(a)); }).length, p)}`);
      const withE2e = pairs.filter(({ e }) => e.endToEndId);
      say(`     end-to-end id equal, where the file has one: ${pct(withE2e.filter(({ e, x }) => e.endToEndId === x.endToEndId).length, withE2e.length)}`);
      say(`     the file's bank reference appears somewhere in the fetched entry: ${pct(pairs.filter(({ e, x }) => e.bankReference && strings(x).some((s) => s.includes(e.bankReference))).length, p)} (file has one: ${pairs.filter(({ e }) => e.bankReference).length})`);
      // which fetched field holds the file's bank reference, and is it the whole value or a part of it
      const where = {};
      const walk = (o, path, ref) => {
        if (o == null) return;
        if (typeof o === "object") { for (const [k, v] of Object.entries(o)) walk(v, Array.isArray(o) ? `${path}[]` : path ? `${path}.${k}` : k, ref); return; }
        const v = String(o);
        if (v === ref) (where[path] ??= { equal: 0, part: 0 }).equal++;
        else if (v.includes(ref)) (where[path] ??= { equal: 0, part: 0 }).part++;
      };
      for (const { e, x } of pairs) if (e.bankReference) walk(x, "", e.bankReference);
      for (const [path, c] of Object.entries(where)) say(`       in ${path}: equal ${c.equal}, as a part ${c.part}`);
      say(`     batches in the file among the pairs: ${pairs.filter(({ e }) => e.details.length > 1).length}`);
    }
  }

  // ---- 6. balances ----
  say("\n6. Balances");
  const tB = issueTicket("Balances");
  const rB = await call("balances", { ticket: tB.jwt, account: acct });
  const bal = verifyResult(rB.jwt, tB.id);
  for (const a of bal.balances ?? []) say(`   types: ${(a.balances ?? []).map((b) => b.balanceType).join(", ") || "-"}; fields: ${[...new Set((a.balances ?? []).flatMap((b) => Object.keys(b)))].sort().join(", ")}`);
  say("\nDone. Three service calls were made (accounts, transactions, balances).");
} catch (e) {
  if (e !== null) { console.error(`\nStopped: ${errText(e)}`); process.exitCode = 1; }
} finally {
  rl.close(); server.close();
}
