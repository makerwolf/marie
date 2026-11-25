# Spike 0005: sevdesk read-only export, what a migration can get

Status: exploratory notes. Basis: one real Austrian sevdesk account, exported through the API with `scripts/sevdesk-export.mjs` (GET only, sample file run). This file records structure only. Record counts, value distributions, fill rates and sizes of that account are deliberately left out; the script writes them to `private/sevdesk-export/summary.json` (git-ignored).

## 1. API facts and sources

All facts below come from the official reference at <https://api.sevdesk.de/> and the OpenAPI spec <https://api.sevdesk.de/openapi.yaml> (v2.0.0, server `https://my.sevdesk.de/api/v1`). The HTML page is a single-page app; the spec is the readable source.

| Topic | Fact | Where |
| --- | --- | --- |
| Authentication | One 32-hex-char token per sevdesk administrator, sent as header `Authorization: <token>`. Tokens never expire; regenerating invalidates the old one. | Spec `info.description`, "Authentication and Authorization" |
| User-Agent | A meaningful `User-Agent` is requested for support. | "API Requests" |
| Pagination | `limit` (1..1000), `offset`, `countAll=true` adds `total` to the response. Docs recommend limits of 10 to 100. | "Pagination" |
| Embed | `embed=a,b` expands nested `{id, objectName}` references into full objects. | "Embedding resources" |
| Status codes | 200, 201, 400, 401, 403, 404, 422 (validation), 500. | "API Responses" |
| Rate limits | The spec does not document any rate limit or 429 behaviour (a text search for rate/throttle/429 finds nothing). Observed: sequential requests at 350 ms spacing, no 429, no rate-limit response headers. | Spec search, own run |
| Versioning | Header `X-Version` selects resource versions; default is the oldest. | "Resource Versioning" |
| Bookkeeping version | `GET /Tools/bookkeepingSystemVersion` returns `{objects:{version:'1.0'|'2.0'}}`. 2.0 = "sevdesk-Update 2.0" (since 2024). | "sevdesk-Update 2.0", tag Basics |
| Tax rules vs tax types | v1 documents carry `taxType` (`default`, `eu`, `noteu`, `ss`, `custom` + `taxSet`) and voucher positions use `accountingType`. v2 documents carry `taxRule` (ids 1..21) and positions use `accountDatev`. Objects created under v1 keep `taxType` in responses. `ReceiptGuidance/*` is the v2 way to list booking accounts per tax rule. | "sevdesk-Update 2.0", tags Voucher, VoucherPos |
| Invoice/offer/credit-note PDF | `GET /Invoice/{id}/getPdf`, `/Order/{id}/getPdf`, `/CreditNote/{id}/getPdf` return JSON `{filename, mimetype, base64encoded, content}`. Query `preventSendBy=true` avoids marking the document as sent. Also `GET /Invoice/{id}/getXml` (e-invoice). | Operations `invoiceGetPdf` etc. |
| Voucher (receipt) files | Not documented as a per-voucher download. Documented: `GET /Export/voucherZip` (sevQuery filter). In our test it returned HTTP 200 with `content: null`, so it is unusable as is. What worked is the undocumented `GET /Document/{voucher.document.id}/download`. | Spec; own test |
| Payment links | Documented: voucher/invoice/credit note `bookAmount` (POST, mutating) and `GET /Invoice/{id}/getIsPartiallyPaid` (boolean). The transaction-to-document link is not on the documented `CheckAccountTransaction` schema. It is exposed by the undocumented `GET /CheckAccountTransactionLog` (see section 4). | Spec; own test |
| Exports | `Export/datevCSV`, `invoiceCsv`, `transactionsCsv`, `contactListCsv`, `voucherListCsv`, `createDatev*ExportJob` exist. Not used (some create server-side jobs). | Tag Export |

Documented GET lists that the spec has for this scope: Contact, ContactAddress, CommunicationWay(+Key), AccountingContact, ContactCustomField(+Setting), CheckAccount, CheckAccountTransaction, PrivateTransactionRule, Part, Invoice(+Pos), Order(+Pos), CreditNote(+Pos), Voucher(+Pos), Tag, TagRelation, ReceiptGuidance. **Not in the spec at all**: accounting types, tax rules/sets, cost centres, units, categories, SevClient settings, numbering sequences, documents. Those were probed as plain list GETs (marked "undocumented" below).

## 2. Account facts

- Bookkeeping system version: **1.0** (old system; `taxType`/`taxSet`/`accountingType` in use, no `taxRule` on documents).
- Chart of accounts setting `skrAt`; default currency EUR.
- Numbering (via undocumented `SevSequence`): formats exist for invoice (`RE`), offer (`AN`), order confirmation (`AB`), delivery note (`LI`), credit note (`CN`), contact, part, asset, debitor, creditor; each with a `format` pattern and `nextSequence`.

## 3. Resources: endpoint and key fields

Numeric values arrive as strings (`"12.5"`), booleans as `"0"/"1"`, dates as ISO datetimes with offset.

| Resource | Endpoint | Notes |
| --- | --- | --- |
| contacts | `/Contact?depth=1&embed=category` | `depth=1` needed to include persons (default only organisations). Fields: name, surename/familyname (persons), name2, customerNumber, vatNumber, taxNumber, defaultTimeToPay, defaultShowVat, exemptVat, taxType, governmentAgency, buyerReference, parent (person to organisation), category ref, status. |
| contact addresses | `/ContactAddress` | street/zip/city, country ref (StaticCountry), category ref, `contact` ref. |
| communication ways | `/CommunicationWay` | type (EMAIL, WEB, …), key ref, `main`. |
| communication way keys | `/CommunicationWayKey` | static lookup (Private, Work, Fax, Mobile, ...). |
| accounting contacts | `/AccountingContact` | debitorNumber / creditorNumber; `contact` ref is often missing, `contactName` as free text. |
| custom fields | `/ContactCustomField(Setting)` | not used in the test account. |
| parts | `/Part` | name, partNumber, price/priceNet/priceGross, taxRate, unity ref, stock fields, category ref. |
| invoices | `/Invoice` | See below. |
| invoice positions | `/InvoicePos` (unfiltered works) | invoice ref, part ref, name, text, quantity, price, priceNet/Gross/Tax, taxRate, discount, isPercentage, unity ref, positionNumber, priority. |
| orders (offers) | `/Order` | orderType (`AN` = offer), status (100, 200, 300, 500, 750, 1000 seen), `version`, header/headText/footText, address block, `sendType`, sums, taxType. |
| order positions | `/OrderPos` | like invoice positions plus `optional`, `optionalChargeable`. |
| credit notes + positions | `/CreditNote`, `/CreditNotePos` | none in the test account (not exercised). |
| vouchers | `/Voucher` | See below. |
| voucher positions | `/VoucherPos` (unfiltered works) | voucher ref, accountingType ref, taxRate, net flag, isAsset, isGwg, comment, sumNet/sumTax/sumGross, estimatedAccountingType. |
| check accounts | `/CheckAccount` | type `online` (IBAN, balance, bankServer, lastSync) or `offline`; currency. |
| transactions | `/CheckAccountTransaction` | valueDate, entryDate, amount (signed), paymtPurpose, payeePayerName, payeePayerAcctNo, payeePayerBankCode, checkAccount ref, status (100, 200, 300, 350, 400 seen), compareHash, externalId, primaNotaNo, source/targetTransaction (transfers). |
| transaction log (link table) | `/CheckAccountTransactionLog` (undocumented) | checkAccountTransaction ref, **object ref (Voucher or Invoice)**, amountPaid, bookingDate, fromStatus > toStatus. |
| private transaction rules | `/PrivateTransactionRule` | not used in the test account. |
| tags / relations | `/Tag`, `/TagRelation` | tags have a name only; relation points to any object. |
| accounting types | `/AccountingType` (undocumented) | name, skr03/skr04/skrAt/skrCh numbers (skrAt only on a minority of rows), type, parent, hidden/active, contraAccount, uuid5. Custom ones have a `sevClient`. Most of the types actually used by positions have an skrAt number, but not all. |
| account datev (v2 booking accounts) | `/AccountDatev` (undocumented) | number, name, number03, revenue/expense/asset flags, taxRule. Present although the account is v1. |
| tax rules | `/TaxRule` (undocumented) | static list: codes such as `USTPFL_UMS_EINN`, `INNERGEM_LIEF`, `REV_CHARGE_13B_*`, `KLEINUNTERNEHMER_P19`, `OSS_*`; each with `countryClient` and `countryContactType`. Names and descriptions are specific to German law. |
| tax sets | `/TaxSet` (undocumented) | taxRate, text, vatReportField*, show-in-invoice/voucher flags. The v1 `custom` tax type points here. |
| categories | `/Category` (undocumented) | shared category table for contacts, parts, addresses, documents, tasks (objectType). |
| units | `/Unity` (undocumented) | name, translationCode, `uneceTradeUnitCode`. |
| payment methods | `/PaymentMethod` (undocumented) | name, text, electronicInvoiceId. |
| cost centres | `/CostCentre` (undocumented) | not used in the test account. |
| sev client | `/SevClient` (undocumented) | company master data and many settings (print options, reminder duration, default time to pay, currency, chart of accounts, subscription type). |
| numbering | `/SevSequence` (undocumented) | see section 2. |
| documents | `/Document` (undocumented) | lists invoice and order PDFs only: mimeType, filename, extension, filesize, baseObject ref, folder ref. Voucher files are **not** listed here. |
| Country, Currency | `/Country`, `/Currency` | HTTP 400; not available as plain lists. |
| ReceiptGuidance | `/ReceiptGuidance/forAllAccounts` | HTTP 500 on this v1 account. |

### Invoices

status: 200 (open), 1000 (paid) seen. invoiceType: `RE` (regular), `SR` (cancellation), `AR` (advance invoice). taxType: default, eu, noteu. Fields: invoiceNumber, invoiceDate, deliveryDate, contact ref, address block (addressName; street/zip/city often only inside the block text), header, sums (net/tax/gross plus Accounting and ForeignCurrency variants), sendType (`VPDF`, `VM`), showNet, taxRate (**unreliable on the document head: almost always 0; use the positions**), `paidAmount`, `payDate`, `paymentMethod`, `timeToPay`, `dunningLevel`, `origin` (Order or Invoice), `accountNextInvoice` (recurring), `customerInternalNote`, `einvoiceReference`. `enshrined` is empty everywhere (no locked documents visible).

### Vouchers

status: 50 (draft), 100 (open), 750 (partially paid), 1000 (paid). creditDebit: C (expense), D (revenue). voucherType: VOU, RV (recurring). taxType: custom (with `taxSet`) or default. Fields: voucherDate, supplierName (free text, usually set), `supplier` ref (rarely set), description, `document` ref (file; set on most vouchers), payDate, paymentDeadline, iban, vatNumber, `origin` voucher ref, `resultDisdar` (sevdesk's recognition result), recurring* fields, paidAmount, sums, currency.

Data-quality observations (kinds of problems, to be handled by an import report):

- tax rates on voucher positions that are not Austrian rates;
- an implausible voucher date (data-entry error);
- `supplier` references that do not resolve to a contact in the export;
- vouchers without a currency; a few in a foreign currency;
- voucher positions whose voucher is not in the export.

## 4. How things relate

- Invoice -> contact: `contact` ref. Invoice -> positions: `InvoicePos.invoice`; positions -> part (`part`, optional) and unit.
- Offer (Order, type `AN`) -> invoice: stored on the invoice as `origin` = `{Order}`; the order has no back reference, but `Order/{id}/getRelatedObjects` exists. Invoice -> invoice origin (advance/final or cancellation).
- Voucher -> positions: `VoucherPos.voucher`; position -> `accountingType` (booking account, v1). Voucher -> contact: `supplier` (optional) plus free text `supplierName`. Voucher -> file: `voucher.document.id`, file via undocumented `/Document/{id}/download`.
- Payment link (the answer to "marked paid by which transaction"): `CheckAccountTransactionLog` rows link one transaction to one voucher or invoice with `amountPaid` and `bookingDate`. In the test account nearly all paid invoices and vouchers have such a row; a few do not. Documents also carry `paidAmount` and `payDate`. Transaction `status` 400 means booked/linked, 100 new, 300 private, 350 auto-booked.
- Transactions -> account: `checkAccount` ref. Transfers between accounts: `sourceTransaction`/`targetTransaction`.
- Tags: `TagRelation.tag` + `TagRelation.object`.
- Categories: one shared table (`Category.objectType`).
- Numbering: `SevSequence` (format pattern + next number); the invoice number string is stored per invoice.

## 5. Files (sample run, no `--all-files`)

- Vouchers: the 5 newest voucher files via `/Document/{id}/download`: all fetched, all PDF by magic bytes (the declared `mimetype` is `null`, so the type must be sniffed).
- Invoice PDFs: 3 fetched via `getPdf?preventSendBy=true`, `application/pdf`.
- Full run: `node scripts/sevdesk-export.mjs --all-files` (not executed). It also fetches PDFs of all non-draft invoices, offers and credit notes, so it re-renders documents server-side; this was not tested at scale.

## 6. What the API cannot give (or we could not get)

- Audit history / change log, who changed what: no endpoint seen. Only `createUser`, `create`, `update` timestamps on records.
- E-mail log (what was sent to whom): only the `sendDate`/`sendType` on documents; no mail bodies or recipients.
- Original upload metadata of voucher files: the voucher `/Document` rows are not listable; the single `/Document/{id}` call returns `filename`, `filesize`, `mimeType`, `extension`, `contentHash` (empty), `createUser`, `create`.
- Filed VAT returns (UVA): no resource found in the spec. Only the VAT-relevant inputs (tax rates, tax sets, accounting types) are available.
- Documented-as-v2-only data (`taxRule` on documents, `ReceiptGuidance`, `AccountDatev` use) is not populated for a v1 account; `ReceiptGuidance` returns 500.
- Official voucher file download: none documented (`Export/voucherZip` returned empty content).
- Locked state: `enshrined` is empty everywhere, so "festgeschrieben" state is not visible.

## 7. Errors met during the work

- `GET /ReceiptGuidance/forAllAccounts`: HTTP 500 (v1 account).
- `GET /Country`, `GET /Currency`: HTTP 400 (not list endpoints).
- `GET /Export/voucherZip`: HTTP 200 but `content: null` (retried once with another date filter, same).
- `GET /Document/{id}/getFile`, `/DocServer/getDocument`: HTTP 404 (guessed paths, not used).
- No 429, no 401/403.

## 8. First mapping: sevdesk -> MARIE

| sevdesk | MARIE concept | Gaps / decisions |
| --- | --- | --- |
| Contact (+ `parent` for persons), ContactAddress, CommunicationWay | contact (organisation or person, addresses, e-mail/web) | Multiple addresses and ways map 1:n. Tax number and VAT id may be empty. AccountingContact debitor/creditor numbers have no MARIE counterpart (keep as external reference). `governmentAgency`, `buyerReference` map to e-invoice fields. |
| Order type `AN` | estimate (offer) | Status codes 100..1000 need a mapping to MARIE estimate states; the "invoiced" link exists only via `Invoice.origin`. Order confirmation (`AB`) and delivery note (`LI`) numbering exists; such documents were not exercised. |
| Invoice, InvoicePos | invoice, invoice lines | Types `RE` regular, `SR` cancellation, `AR` advance; status 200/1000 map to open/paid. Rates are strings. `taxType` (v1) must be translated to MARIE tax codes, including reverse-charge and `eu`/`noteu` variants. Tax rate per position only. Original PDFs should be stored as the legal copy (getPdf). |
| Credit note | credit note | Endpoint known, unexercised. |
| Voucher, VoucherPos, Document | receipt (Beleg) with lines and attached file | A voucher has one total with positions per booking account; `creditDebit` C = expense, D = revenue voucher. Supplier is optional; `supplierName` free text is the fallback. File only via the undocumented endpoint. Assets (`isAsset`) need depreciation handling. Recurring vouchers (RV) exist. |
| CheckAccount, CheckAccountTransaction | bank account, bank transaction | Signed amounts; counterpart name/IBAN/BIC and purpose present. Status 300 (private) has no obvious MARIE concept (could be "excluded"). |
| CheckAccountTransactionLog | reconciliation (transaction <-> invoice/receipt, amount) | Undocumented but complete enough to rebuild matches including part payments (`amountPaid`). |
| AccountingType (v1), AccountDatev (v2) | category / ledger account (Austrian chart) | `skrAt` numbers exist for most types in use, not for all. Custom accounts have `sevClient` set. |
| TaxSet, TaxRule, `taxType` | tax code | v1 data has no `taxRule`; the static tax rules are German-centric (`countryClient` DE/EU/NOT_EU). Austrian codes and UVA lines must come from MARIE; non-Austrian rates on vouchers need review. |
| Part, Unity | product, unit | Unit has a UN/ECE code (good for e-invoicing). |
| Category | tags/groups | Shared table across object types; only the used ones matter. |
| Tag, TagRelation | tag | |
| SevClient, SevSequence | organisation settings, numbering | Many print/layout settings with no MARIE equivalent; numbering formats must be parsed. |
| CostCentre | cost centre | Unexercised. |

## 9. Script behaviour (for reproduction)

`scripts/sevdesk-export.mjs`: Node 24, no dependencies, reads the token from `private/sevdesk.env`, sends only HTTP GET to `https://my.sevdesk.de/api/v1` with the token in the `Authorization` header, 350 ms spacing, retry/back-off on 429 and 5xx, limit 100 with `countAll`. Output under `private/sevdesk-export/` (one JSON per resource, `files/`, `summary.json`). Console and `summary.json` hold structure only.

Known quirk: in the summary's `files.vouchers` object the key `vouchersWithDocument` shows the number of files requested in the sample, while `vouchersWithDocumentRef` holds the total with a document reference.
