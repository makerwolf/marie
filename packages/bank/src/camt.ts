import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { BankParseError } from './errors.js';
import type { ParsedEntry, ParsedEntryDetail, ParsedStatement, StatementFormat } from './types.js';
import { assertSize, assertSupportedCurrency, collapse, decodeText, normalizeIban, parseMinorUnits, shorten } from './values.js';

type Node = Record<string, unknown>;

const NS = /xmlns(?::\w+)?\s*=\s*["']urn:iso:std:iso:20022:tech:xsd:([a-z]+\.\d{3}\.\d{3}\.\d{2})["']/;

/** Decodes XML bytes; a byte order mark or an encoding declaration of ISO-8859-1 / windows-1252 is honoured. */
function decodeXml(bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const declared = /<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(head)?.[1]?.toLowerCase();
  const legacy = declared === 'iso-8859-1' || declared === 'windows-1252' || declared === 'latin1';
  return decodeText(bytes, legacy ? 'windows-1252' : 'utf-8');
}

/** The ISO 20022 message id from the root namespace ("camt.053.001.02"), or null when the text is not such an XML message. */
export function messageIdOf(text: string): { xml: boolean; id: string | null } {
  const start = text.replace(/^﻿/, '').trimStart();
  if (!start.startsWith('<')) return { xml: false, id: null };
  const match = NS.exec(text.slice(0, 4096));
  return { xml: true, id: match?.[1] ?? null };
}

function arr(value: unknown): unknown[] {
  if (value === undefined || value === null || value === '') return [];
  return Array.isArray(value) ? value : [value];
}

function obj(value: unknown): Node | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Node) : undefined;
}

/** Text of an element (also when it carries attributes), or undefined. */
function text(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  const node = obj(value);
  const inner = node?.['#text'];
  return typeof inner === 'string' ? inner : undefined;
}

function child(node: Node | undefined, ...path: string[]): unknown {
  let current: unknown = node;
  for (const key of path) {
    const next = obj(current);
    if (next === undefined) return undefined;
    current = next[key];
  }
  return current;
}

function childText(node: Node | undefined, ...path: string[]): string | undefined {
  const value = child(node, ...path);
  return text(Array.isArray(value) ? value[0] : value);
}

function required(node: Node | undefined, where: string, ...path: string[]): string {
  const value = childText(node, ...path);
  if (value === undefined || value.trim() === '') {
    throw new BankParseError('missing_element', `The statement lacks the mandatory element ${[where, ...path].join('/')}.`);
  }
  return value.trim();
}

function isoDate(node: Node | undefined, where: string): string {
  const raw = childText(node, 'Dt') ?? childText(node, 'DtTm');
  if (raw === undefined) throw new BankParseError('missing_element', `The statement lacks the mandatory element ${where}/Dt or ${where}/DtTm.`);
  return checkIso(raw.trim(), where);
}

function checkIso(raw: string, where: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(raw);
  if (match) {
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) return `${match[1]}-${match[2]}-${match[3]}`;
  }
  throw new BankParseError('bad_date', `${where}: "${shorten(raw)}" is not an ISO date.`);
}

function optionalDate(node: Node | undefined, where: string): string | null {
  if (node === undefined) return null;
  const raw = childText(node, 'Dt') ?? childText(node, 'DtTm');
  return raw === undefined ? null : checkIso(raw.trim(), where);
}

/** Amount element with its Ccy attribute: [minor units unsigned, currency]. */
function amountOf(value: unknown, where: string): { minor: number; currency: string } {
  const node = Array.isArray(value) ? value[0] : value;
  const raw = text(node);
  const ccy = obj(node)?.['@_Ccy'];
  if (raw === undefined || raw.trim() === '') throw new BankParseError('missing_element', `The statement lacks the mandatory element ${where}.`);
  if (typeof ccy !== 'string') throw new BankParseError('missing_element', `The amount ${where} has no currency (attribute Ccy).`);
  const currency = assertSupportedCurrency(ccy);
  const trimmed = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) throw new BankParseError('bad_amount', `${where}: "${shorten(raw)}" is not an amount.`);
  return { minor: parseMinorUnits(trimmed, '.', where), currency };
}

function direction(value: string | undefined, where: string): 1 | -1 {
  if (value === 'CRDT') return 1;
  if (value === 'DBIT') return -1;
  throw new BankParseError('missing_element', `${where}/CdtDbtInd must be CRDT or DBIT${value === undefined ? ' and is missing' : `, found "${shorten(value)}"`}.`);
}

function isTrue(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === 'true';
}

function remittanceOf(rmt: Node | undefined): string | null {
  if (rmt === undefined) return null;
  const parts: string[] = [];
  for (const line of arr(rmt['Ustrd'])) {
    const t = text(line);
    if (t !== undefined) parts.push(t);
  }
  for (const strd of arr(rmt['Strd'])) {
    const ref = childText(obj(strd), 'CdtrRefInf', 'Ref');
    if (ref !== undefined) parts.push(ref);
    for (const info of arr(child(obj(strd), 'AddtlRmtInf'))) {
      const t = text(info);
      if (t !== undefined) parts.push(t);
    }
  }
  return collapse(parts.join(' '));
}

interface Party {
  name: string | null;
  iban: string | null;
}

/** The debtor for money coming in, the creditor for money going out. Version .08 may put the name under Pty. */
function counterparty(related: Node | undefined, credit: boolean): Party {
  if (related === undefined) return { name: null, iban: null };
  const party = obj(related[credit ? 'Dbtr' : 'Cdtr']);
  const name = childText(party, 'Nm') ?? childText(party, 'Pty', 'Nm');
  const iban = childText(obj(related[credit ? 'DbtrAcct' : 'CdtrAcct']), 'Id', 'IBAN');
  return { name: collapse(name), iban: normalizeIban(iban) };
}

function detailOf(tx: Node, entrySign: 1 | -1, entryCredit: boolean, reversed: boolean, entryCurrency: string): ParsedEntryDetail {
  const own = childText(tx, 'CdtDbtInd');
  const credit = own === undefined ? entryCredit : own === 'CRDT';
  // The amount of a detail is optional in the schema; without it the detail still names the party and the reference.
  const amountNode = tx['Amt'] ?? child(tx, 'AmtDtls', 'TxAmt', 'Amt');
  let amount: number | null = null;
  if (amountNode !== undefined) {
    const { minor, currency } = amountOf(amountNode, 'TxDtls/Amt');
    if (currency !== entryCurrency) throw new BankParseError('bad_amount', 'A detail of a batch entry has another currency than the entry.');
    amount = (own === undefined ? entrySign : own === 'CRDT' ? 1 : -1) * minor;
  }
  const party = counterparty(obj(tx['RltdPties']), credit !== reversed);
  return {
    amount,
    counterpartyName: party.name,
    counterpartyIban: party.iban,
    remittance: remittanceOf(obj(tx['RmtInf'])),
    endToEndId: endToEnd(tx),
  };
}

function endToEnd(tx: Node): string | null {
  const id = collapse(childText(tx, 'Refs', 'EndToEndId'));
  return id === null || id.toUpperCase() === 'NOTPROVIDED' ? null : id;
}

function entryOf(raw: Node, statementCurrency: string | null): ParsedEntry {
  const { minor, currency } = amountOf(raw['Amt'], 'Ntry/Amt');
  if (statementCurrency !== null && currency !== statementCurrency) {
    throw new BankParseError('unsupported_currency', `An entry is in ${currency} but the account is in ${statementCurrency}; statements with mixed currencies are not supported.`);
  }
  const indicator = direction(childText(raw, 'CdtDbtInd'), 'Ntry');
  // CdtDbtInd is the direction of this entry on the account, also for a reversal: a returned debit arrives as CRDT with
  // RvslInd true. The parties stay those of the original payment, so the counterparty is on the other side then.
  const reversed = isTrue(childText(raw, 'RvslInd'));
  const signed = indicator * minor;
  const bookingDate = isoDate(obj(raw['BookgDt']), 'Ntry/BookgDt');
  const valueDate = optionalDate(obj(raw['ValDt']), 'Ntry/ValDt');
  const transactions: Node[] = [];
  for (const details of arr(raw['NtryDtls'])) {
    for (const tx of arr(obj(details)?.['TxDtls'])) {
      const node = obj(tx);
      if (node !== undefined) transactions.push(node);
    }
  }
  const credit = indicator === 1;
  // NtryRef is not used: it is often a running number per statement, which differs between overlapping statements.
  const reference = collapse(childText(raw, 'AcctSvcrRef'));
  const additional = collapse(childText(raw, 'AddtlNtryInf'));
  const batch = transactions.length > 1;
  let party: Party = { name: null, iban: null };
  let remittance: string | null = null;
  let endToEndId: string | null = null;
  const details: ParsedEntryDetail[] = [];
  if (batch) {
    for (const tx of transactions) details.push(detailOf(tx, indicator, credit, reversed, currency));
    remittance = additional;
  } else if (transactions[0] !== undefined) {
    const tx = transactions[0];
    party = counterparty(obj(tx['RltdPties']), credit !== reversed);
    remittance = remittanceOf(obj(tx['RmtInf'])) ?? additional;
    endToEndId = endToEnd(tx);
  } else {
    remittance = additional;
  }
  return {
    bookingDate,
    valueDate,
    amount: signed,
    currency,
    counterpartyName: party.name,
    counterpartyIban: party.iban,
    remittance,
    endToEndId,
    bankReference: reference,
    details,
  };
}

function balanceOf(balances: unknown[], codes: string[], statementCurrency: string | null): number | null {
  for (const code of codes) {
    for (const balance of balances) {
      const node = obj(balance);
      const type = childText(node, 'Tp', 'CdOrPrtry', 'Cd');
      if (type !== code) continue;
      const { minor, currency } = amountOf(node?.['Amt'], `Bal(${code})/Amt`);
      if (statementCurrency !== null && currency !== statementCurrency) {
        throw new BankParseError('unsupported_currency', `The ${code} balance is in ${currency} but the account is in ${statementCurrency}.`);
      }
      return direction(childText(node, 'CdtDbtInd'), `Bal(${code})`) * minor;
    }
  }
  return null;
}

function parseXml(xml: string): Node {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    // Values stay strings: an IBAN or a reference must never turn into a number.
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    ignoreDeclaration: true,
    ignorePiTags: true,
    maxNestedTags: 40,
  });
  try {
    if (XMLValidator.validate(xml) !== true) throw new Error('invalid');
    const parsed = parser.parse(xml) as unknown;
    const root = obj(parsed);
    if (root === undefined) throw new Error('empty');
    return root;
  } catch {
    throw new BankParseError('not_xml', 'The file is not well-formed XML.');
  }
}

export function parseCamt053(bytes: Uint8Array): ParsedStatement[] {
  assertSize(bytes);
  const xml = decodeXml(bytes);
  const { xml: looksLikeXml, id } = messageIdOf(xml);
  if (!looksLikeXml) throw new BankParseError('not_xml', 'The file is not XML. Expected a camt.053 bank statement.');
  // No document type declarations at all: they are the way to entity expansion and external entities.
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw new BankParseError('dtd_not_allowed', 'The file contains a document type declaration or entity definitions, which are not accepted in bank statements.');
  }
  if (id !== 'camt.053.001.02' && id !== 'camt.053.001.08') {
    throw new BankParseError(
      'wrong_message_type',
      id === null
        ? 'The file is XML but not an ISO 20022 message. Expected a camt.053.001.02 or camt.053.001.08 bank statement.'
        : `The file is a ${id} message. Expected a camt.053.001.02 or camt.053.001.08 bank statement (account statement, not a report or notification).`,
    );
  }
  const format: StatementFormat = id;
  const root = parseXml(xml);
  const document = obj(root['Document']);
  const statements = arr(child(document, 'BkToCstmrStmt', 'Stmt'));
  if (document === undefined || child(document, 'BkToCstmrStmt') === undefined) {
    throw new BankParseError('missing_element', 'The statement lacks the mandatory element Document/BkToCstmrStmt.');
  }
  if (statements.length === 0) throw new BankParseError('missing_element', 'The file holds no statement (Document/BkToCstmrStmt/Stmt).');
  return statements.map((raw) => statementOf(obj(raw), format));
}

function statementOf(stmt: Node | undefined, format: StatementFormat): ParsedStatement {
  if (stmt === undefined) throw new BankParseError('missing_element', 'A statement (Stmt) is empty.');
  const acct = obj(stmt['Acct']);
  if (acct === undefined) throw new BankParseError('missing_element', 'The statement lacks the mandatory element Stmt/Acct.');
  const accountIban = normalizeIban(childText(acct, 'Id', 'IBAN'));
  const balances = arr(stmt['Bal']);
  const declared = childText(acct, 'Ccy');
  const currency = declared !== undefined ? assertSupportedCurrency(declared) : firstBalanceCurrency(balances);
  const range = obj(stmt['FrToDt']);
  const from = childText(range, 'FrDtTm');
  const to = childText(range, 'ToDtTm');
  let skippedPending = 0;
  const entries: ParsedEntry[] = [];
  for (const raw of arr(stmt['Ntry'])) {
    const node = obj(raw);
    if (node === undefined) throw new BankParseError('missing_element', 'An entry (Ntry) is empty.');
    // Version .02: <Sts>BOOK</Sts>; version .08: <Sts><Cd>BOOK</Cd></Sts>.
    const status = (text(node['Sts']) ?? childText(node, 'Sts', 'Cd'))?.trim();
    if (status === undefined || status === '') throw new BankParseError('missing_element', 'An entry lacks the mandatory element Ntry/Sts.');
    if (status === 'BOOK') entries.push(entryOf(node, currency));
    else if (status === 'PDNG' || status === 'INFO' || status === 'FUTR') skippedPending += 1;
    else throw new BankParseError('missing_element', `An entry has the unknown status "${shorten(status)}" (Ntry/Sts); expected BOOK, PDNG, INFO or FUTR.`);
  }
  return {
    format,
    accountIban,
    currency,
    from: from === undefined ? null : checkIso(from.trim(), 'Stmt/FrToDt/FrDtTm'),
    to: to === undefined ? null : checkIso(to.trim(), 'Stmt/FrToDt/ToDtTm'),
    openingBalance: balanceOf(balances, ['OPBD', 'PRCD'], currency),
    closingBalance: balanceOf(balances, ['CLBD'], currency),
    entries,
    skippedPending,
  };
}

function firstBalanceCurrency(balances: unknown[]): string | null {
  for (const balance of balances) {
    const ccy = obj(obj(balance)?.['Amt'])?.['@_Ccy'];
    if (typeof ccy === 'string') return assertSupportedCurrency(ccy);
  }
  return null;
}
