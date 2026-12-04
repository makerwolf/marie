# ADR-0031: No EBICS; the file import is the bank connection

- Status: Accepted
- Date: 2026-12-04
- Decided by: project owner

Amends points 1 to 3 of [ADR-0006](0006-bank-connection-ebics.md). Point 4
(file import of camt.053 and CSV) stands and becomes the only bank
connection.

## Context

ADR-0006 chose EBICS as the bank connection and added the file import
because the offer of the first user's bank was unknown. The offer of the
Sparkasse arrived on 2026-12-04: EUR 99 for activation and EUR 34 per
month. The owner declined it as out of proportion for a sole proprietor.
Without a bank to test against there is no EBICS spike, and the Austrian
parameters stay unconfirmed.

Other ways to fetch statements automatically were looked at on 2026-12-04
(tags: [F] read on the fetched page, [S] seen only in a search summary;
"checked twice" means the main session fetched the page again after the
research run):

- **Enable Banking** offers a free "restricted" production mode for
  accounts a person links to their own application, and lists Erste Bank
  and Sparkasse for Austria. [F]
  <https://enablebanking.com/docs/api/linked-accounts/>,
  <https://enablebanking.com/docs/markets/at/>.
  Its terms limit production use without a contract to evaluation and to
  "the personal use of private individuals" and grant no right to use the
  API "for any business or professional purpose"; a business user may
  activate an application, which then counts as evaluation until Enable
  Banking gives written notice. [F, checked twice]
  <https://enablebanking.com/terms/>, section "Restriction of Use".
  Whether the Sparkasse gives access to business accounts there was not
  found. Paid use needs a contract; no prices are published. [F]
  <https://enablebanking.com/docs/faq>
- **open-banking.io** resells Enable Banking with self-service sign-up:
  EUR 3 per month for the first account, EUR 1 for each further one; its
  terms say the service is "for businesses and private users alike". [F,
  checked twice] <https://open-banking.io/>, <https://open-banking.io/en/terms>.
  Neither page names Austria or the Sparkasse. Bank data would pass
  through two third parties.
- **YAXI** publishes a free tier for open-source projects. [F]
  <https://yaxi.tech>. Its terms and its coverage of Austria were not read.
- **GoCardless Bank Account Data** (formerly Nordigen): the legacy product
  was discontinued and the announcement points to the sales team; whether
  a person can still sign up alone was not confirmed. [F]
  <https://gocardless.com/bank-account-data/announcement>
- **Yapily, Tink, finAPI, Salt Edge, TrueLayer**: production through sales
  only, with no published price or prices from EUR 200 per month. [S]
- Limits that apply to every PSD2 route: a consent lasts 180 days at most
  at most banks and is renewed by the person in online banking; many banks
  allow about four fetches a day without the person present. [F] Enable
  Banking FAQ (above).
- **ErsteConnect**, an API of Erste Group for corporate clients, needs no
  PSD2 certificate according to the bank. [F]
  <https://www.erstegroup.com/en/erste-open-banking>. A second look on
  2026-12-04 at the developer portal: it is "exclusively for corporate
  accounts" ("Retail customers cannot make use of this product"), needs a
  contract with Erste Group Bank and a WAC certificate that the portal
  generates free of charge, and reaches Erste Bank and Sparkassen Austria
  for account information directly; fees "may vary" by main bank and are
  not published. [F] <https://developers.erstegroup.com/ersteconnect>,
  <https://developers.erstegroup.com/support/faq/bank.egb>. Whether the
  business account of a sole proprietor at a Sparkasse counts as a
  corporate account, and the price, are not stated. Not asked.
- **Access to the bank's PSD2 API without an aggregator** is not open to
  the account holder, self-hosted or not (read on 2026-12-04). The bank
  answers the question "Can I use the PSD2 APIs to access my own data?"
  with "No. Our PSD2 APIs are only available for PSD2 licensed Third Party
  Providers", and production needs a QWAC. [F]
  <https://developers.erstegroup.com/support/faq/common>,
  <https://developers.erstegroup.com/docs/tutorial/at-creating-an-app>.
  Such a certificate carries the authorisation number and the role of a
  payment service provider (Article 34 of Delegated Regulation (EU)
  2018/389) [F]
  <https://eur-lex.europa.eu/legal-content/DE/TXT/HTML/?uri=CELEX:32018R0389>;
  the registration as an account information service provider is made by
  an undertaking with the FMA and needs a professional indemnity insurance
  (§ 15 ZaDiG 2018) [F]
  <https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=20010182&Paragraf=15>.
  The sandbox is open to everyone. That FinTS does not exist at Austrian
  banks is from the main session's knowledge, not read at a source.
- **George Business** exports the account history as CSV, Excel or JSON,
  by hand. [F, checked twice]
  <https://www.sparkasse.at/de/george-help/george-business/transaktionen-und-suche/drucken-und-exportieren/export-ihrer-kontohistorie>
- The owner downloaded a statement of the real account as camt.053 without
  EBICS (file name ending in `_C53.xml`, one booking day). MARIE's parser
  read it on 2026-12-04: version `camt.053.001.02`, opening balance plus
  entries equals closing balance, every entry has a bank reference. Only
  the parser ran; the file did not go through the server's import, and
  where in the online banking the file comes from is not written down.

## Decision

1. MARIE builds no EBICS connection. The points of ADR-0006 about EBICS
   (participant class, versions, key storage, set-up assistant) are not
   carried out.
2. The bank connection is the file import of
   [ADR-0020](0020-bank-statements-and-matching.md): camt.053 first, CSV
   with a column mapping for banks without it.
3. No aggregator is built now. The `BankConnection` interface stays, so a
   later connector (an aggregator, or EBICS by someone whose bank offers it
   at a fair price) fits without a change of the import behind it.
4. If an automatic fetch is taken up again, the first candidate to check is
   an aggregator whose terms allow business use and where every
   installation holds its own account with the provider; MARIE itself never
   becomes a contract party or holds a shared key.

## Consequences

- Statements arrive by an upload by hand. With one file per booking day the
  comfort of that upload matters (several files at once, a clear answer for
  a file that was imported before); this was not looked at here.
- The JVM "formats" service loses EBICS as a reason
  ([ADR-0015](0015-tech-stack.md)); e-invoice validation remains its
  purpose.
- No bank keys are stored, so there is nothing of this kind in backups.
- Bank data keeps flowing from the bank to the user's server only, without
  a third party, as ADR-0006 wanted.
- The Austrian EBICS parameters and the question which camt.053 version
  EBICS delivers stay unanswered. Through the online banking the Sparkasse
  delivers version .02.

## Alternatives considered

- **Pay for EBICS:** works, but costs more per year than the whole
  bookkeeping software it would serve.
- **Enable Banking in restricted mode:** free and technically the closest
  fit, but the terms exclude business use and tolerate it only until
  notice. Not a base for bookkeeping.
- **open-banking.io or YAXI:** cheap or free, terms that allow the use
  (open-banking.io) or were not read (YAXI); the Sparkasse is not
  confirmed at either, both are small providers, and the data passes
  through third parties. Left as leads.
- **Moving to a bank with cheaper EBICS** (ADR-0006 found EUR 7.50 per
  month and EUR 110 set-up at two banks): a change of bank for the sake of
  a download.
- **Reading the online banking's own web interface:** undocumented, likely
  against the bank's terms, and brittle. Not for bookkeeping.
