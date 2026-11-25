# ADR-0006: Bank connection via EBICS and file import

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner (EBICS on 2026-11-24; file import added the same day)

## Context

Bank transactions are needed for payment matching, which is the core of
cash-basis bookkeeping. The owner chose EBICS as the connection. Research on
EBICS in Austria (research date 2026-11-24; tags: [F] read on the fetched
page, [S] seen only in a search summary):

- EBICS 3.0 is replacing the former Austrian Multi Bank Standard. [F]
  <https://www.raiffeisen.at/noew/rlb/de/firmenkunden/zahlungsverkehr/ebics.html>,
  section "EBICS bei Raiffeisen";
  <https://www.volksbank.at/ressourcen/zib/downloads/unternehmer/ebics_faqs_kunden.pdf>
- Banks position it as a corporate product. Published prices were found only
  for easybank (price sheet "Stand Mai 2026": EUR 7.50 per month, EUR 110
  set-up) [F]
  <https://www.easybank.at/resource/blob/96128/1e3a80107d9e7eeb10b726aa404accd6/agb-easy-business-pro-data.pdf>
  and BAWAG (same amounts, as of 01.10.2023) [F]
  <https://www.bawag.at/bawag/businesskunden/sb/zahlungsverkehr/business-banking-ebics>.
  No bank page states whether sole proprietors are eligible.
- Set-up is paper-based: bank parameter sheet and a signed initialisation
  letter; banks give no support for third-party client software. [F]
  Volksbank FAQ (above); 
  <https://www.sparkasse.at/de/george-help/george-business/multibanking/multibanking--ebics-standard-/neue-ebics-verbindungen-einrichten>
- A participant with signature class "T" can fetch statements but cannot
  authorise payments. [F] Volksbank FAQ.
- Account statements are delivered as camt.053 (order type C53 in EBICS 2.5;
  in EBICS 3.0 a business transaction format with service `EOP`, scope `AT`).
  [F] Raiffeisen page, "Technische Details zu EBICS". Which camt.053 version
  Austrian banks deliver is **not confirmed**; the Austrian payment-standards
  pages could not be retrieved.
- No evidence was found that the online banks popular with freelancers (N26,
  Revolut Business, bunq, Qonto, Holvi) offer EBICS in Austria.
- Open-source client libraries exist: ebics-java-client (Java, LGPL-2.1),
  ebics-client-php (PHP, MIT), Epics (Ruby, LGPL-3.0); newer Python and
  Node libraries are immature. None documents the Austrian parameters.
  The Python package `fintech` has a proprietary licence that forbids
  merging into other programs and cannot be used.

## Decision

1. MARIE connects to banks through EBICS, implemented behind a
   `BankConnection` interface, for **read access only**: MARIE registers as a
   class "T" participant and never initiates or signs payments.
2. Both EBICS 3.0 and 2.5 are targeted, and both camt.053 versions (.02 and
   .08) are parsed, until the Austrian parameters are confirmed with a real
   bank.
3. EBICS keys are generated on the server, stored encrypted per organization,
   and included in backups; the set-up assistant produces the initialisation
   letters and explains the paper process.

4. A manual camt.053/CSV file import through the same interface is part of
   the MVP. Reasons: the first user's bank and its EBICS offer are unknown;
   set-up takes days and costs money; many freelancer accounts have no EBICS
   at all; and the camt.053 parser is needed for EBICS anyway, so the extra
   work is an upload form.

## Consequences

- No aggregator, no third-party contract, no PSD2 licence question; bank data
  flows directly from the bank to the user's server.
- An EBICS client must exist in the chosen stack. If no mature library is
  available, options are to write a minimal download-only client or to run an
  existing library as a sidecar. This weighs on the stack decision
  ([ADR-0015](0015-tech-stack.md)).
- The first milestone of the bank work is a spike against the first user's
  actual bank, because the Austrian parameters could not be confirmed from
  documentation.
- Card accounts, PayPal and similar sources are not reachable through EBICS
  and need file import or later connectors.
- Users whose bank offers no EBICS use the file import; payment matching
  works for them, with a manual upload step.

## Alternatives considered

- **PSD2 account-information aggregators:** convenient, but they require a
  contract per operator, are priced for companies, and their free tiers
  exclude business use according to the terms found. Unsuitable as the only
  path for a self-hosted open-source app.
- **File import only:** universally available and free, but manual.
- **No bank connection:** smallest MVP, but removes automatic matching.
