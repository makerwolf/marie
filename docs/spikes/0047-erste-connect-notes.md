# Spike 0047: Erste Connect, what the documentation says

For [ADR-0077](../adr/0077-erste-connect-as-a-second-bank-fetch.md). Read on
2026-12-26 on the developer portal (OpenAPI "ErsteConnect Account Information
API 1.3.0", the wallet API and the tutorials; the pages are drawn by a script
in the browser, a plain download shows an empty shell). **Nothing here was
tried against the bank yet**; what a probe shows goes below, under "Tried".

## Hosts and credentials

| What | Sandbox | Production |
|---|---|---|
| Create a wallet | `POST https://webapi.developers.erstegroup.com/api/egb/sandbox/v1/sandbox-idp/wallets` | `POST https://idp.developers.erstegroup.com/developeridp/api/wallets` |
| Token | `POST …/sandbox-idp/wallets/{walletId}/tokens` | `POST …/developeridp/api/wallets/{walletId}/tokens` |
| Wallet API | `https://webapi.developers.erstegroup.com/api/egb/sandbox/v1/wallet` + `/v1/banks`, `/v1/reconnect` | `…/api/egb/production/v1/wallet` + the same |
| Account information | `https://webapi.developers.erstegroup.com/api/egb/sandbox/v1/aisp` + `/v1/…` | `…/api/egb/production/v1/aisp` + `/v1/…` |

- Every call uses the client certificate (certificate and key, PEM).
- Create a wallet: body `{clientId, clientSecret}`, answer `{walletId,
  walletSecret}`. Token: body `{clientId, clientSecret, walletSecret}`, answer
  `{accessToken, tokenType: "bearer", expiresIn: 3600}`.
- Headers of the API calls: `Authorization: Bearer …`, `web-api-key`,
  `X-Request-ID` (a UUID). `PSU-IP-Address` is mandatory for `/v1/banks` and
  `/v1/reconnect`; on the account calls it says that the person is present
  and is left out otherwise (usually four such calls a day).

## Adding a bank

- `POST /v1/banks` `{ "idpCode": "EBOE" }` gives `{loginUrl, expiresAt?}`.
  `EBOE` is Erste Bank and Sparkassen in Austria. No return address is
  described; after the login "a success page will be shown".
- `POST /v1/reconnect` `{userIdentity: {identityProviderCode,
  userIdentification}}` renews the consent of one identity; same answer.
- At most 10 accounts in 30 days per client id: HTTP 412, code
  `ACCESS_EXCEEDED`.

## Account information

- `GET /v1/accounts`: from the wallet, no call to the bank: `accounts[]` with
  `resourceId`, `iban`, `currency?`, `_ext.identityProviderCode`.
- `GET /v1/account-details`: adds `currency`, `name`, `product`,
  `cashAccountType`, `status`, `bic`, `usage` (`PRIV`, `ORGA`), `ownerName`.
- `GET /v1/identities`: per identity `userIdentity {identityProviderCode,
  userIdentification}`, `accounts`, `tokenValid`, `consent {authorized,
  estimatedExpiration, expiredAt, revokedAt}`.
- `GET /v1/accounts/{resourceId}/transactions?bookingStatus=booked|pending|both&dateFrom&dateTo`
  (booking date, both days included): `{account, transactions: {booked: [],
  pending: [], _links: {next?: {href}}}}`. Fields of an entry:
  `transactionId`, `entryReference`, `endToEndId`, `mandateId`,
  `bookingDate`, `valueDate`, `transactionAmount {currency, amount}` (a
  decimal string, up to three places, negative with a minus),
  `creditorName`, `creditorAccount.iban`, `debtorName`, `debtorAccount.iban`,
  `creditorId`, `remittanceInformationUnstructured`,
  `remittanceInformationUnstructuredArray`,
  `remittanceInformationStructured {reference}`, `additionalInformation`,
  `bankTransactionCode`, `proprietaryBankTransactionCode`.
- `GET /v1/accounts/{resourceId}/balances`: `balances[] {balanceType,
  balanceAmount {currency, amount}, referenceDate}`; types `closingBooked`,
  `expected`, `openingBooked`, `interimAvailable`, `interimBooked`,
  `forwardAvailable`, `nonInvoiced`.

The example of the description shows entries with a `creditorName` and a
positive amount, so sign and other side do not fit together there.

## Errors

Either `{tppMessages: [{category, code, text}]}` or RFC 7807 (`type`,
`title`, `detail`, `code`).

- 401 `CONSENT_INVALID`, `CONSENT_EXPIRED`, `TOKEN_UNKNOWN`,
  `TOKEN_INVALID`, `TOKEN_EXPIRED`, `PSU_CREDENTIALS_INVALID`,
  `CERTIFICATE_*`
- 403 `CONSENT_UNKNOWN`, `SERVICE_BLOCKED`, `RESOURCE_UNKNOWN`,
  `RESOURCE_EXPIRED`
- 429 `ACCESS_EXCEEDED`; 400 `FORMAT_ERROR`, `PERIOD_INVALID`,
  `CONSENT_UNKNOWN`

## Sandbox

The accounts are fixed. The published example has AT452011181938639895
("Current account EBOE") and three more of other banks, with three
transactions a month.

## Tried

Nothing yet: it needs an application in the portal, which only a person can
register.
