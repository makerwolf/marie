/**
 * The calls of the adapter to the YAXI client, as a small interface of its own so that the logic is testable without the library.
 * `createRoutexApi` is the only place that touches `routex-client`.
 */
import {
  AccountField,
  Confirmation,
  Dialog,
  Field,
  Redirect,
  RedirectHandle,
  Result,
  RoutexClient,
  Selection,
  type OBResponse,
} from 'routex-client';

export type YaxiEnvironment = 'production' | 'integration';

/** What a service call answered, reduced to what the adapter needs. */
export type YaxiStep =
  | { kind: 'result'; jwt: string; connectionData: Uint8Array | undefined }
  | { kind: 'redirect'; url: string; context: Uint8Array }
  | { kind: 'redirect_handle'; handle: string; context: Uint8Array }
  | { kind: 'confirmation'; context: Uint8Array; pollingDelaySeconds: number | undefined }
  /** A dialog that asks for a choice or an input (TAN method, user id, TAN): MARIE never answers those. */
  | { kind: 'input' };

export interface YaxiBankInfo {
  id: string;
  displayName: string;
  countries: string[];
  /** True when the bank takes the person to its own page and asks for no credentials in the application. */
  redirectOnly: boolean;
  labels: string[];
}

export interface YaxiApi {
  search(ticket: string, term: string): Promise<YaxiBankInfo[]>;
  info(ticket: string, bankId: string): Promise<YaxiBankInfo>;
  /** Sets the address the bank sends the person back to (before `accounts`). */
  setRedirectUri(uri: string): void;
  registerRedirect(input: { ticket: string; handle: string; redirectUri: string }): Promise<string>;
  /** Accounts with all fields and a recurring consent. */
  accounts(input: { ticket: string; bankId: string }): Promise<YaxiStep>;
  confirmAccounts(input: { ticket: string; context: Uint8Array }): Promise<YaxiStep>;
  transactions(input: { ticket: string; connectionData: Uint8Array }): Promise<YaxiStep>;
  balances(input: { ticket: string; connectionData: Uint8Array; account: { iban: string; currency: string } }): Promise<YaxiStep>;
}

const INTEGRATION_URL = 'https://integration.yaxi.tech/';

function step(response: OBResponse): YaxiStep {
  if (response instanceof Result) return { kind: 'result', jwt: response.jwt, connectionData: response.connectionData };
  if (response instanceof Redirect) return { kind: 'redirect', url: response.url.toString(), context: response.context };
  if (response instanceof RedirectHandle) return { kind: 'redirect_handle', handle: response.handle, context: response.context };
  if (response instanceof Dialog) {
    const input = response.input;
    if (input instanceof Confirmation) {
      // After a confirmation of a redirect the dialog's own context is the dialog kind; the one to confirm with is the input's.
      return { kind: 'confirmation', context: input.context, pollingDelaySeconds: input.pollingDelaySecs };
    }
    if (input instanceof Selection || input instanceof Field) return { kind: 'input' };
  }
  throw new Error('The provider answered with something this adapter does not know.');
}

const info = (found: { id: string; displayName: string; countries: string[]; credentials: { none: boolean }; labels?: string[] }): YaxiBankInfo => ({
  id: found.id,
  displayName: found.displayName,
  countries: found.countries,
  redirectOnly: found.credentials.none === true,
  labels: found.labels ?? [],
});

/** One client per flow or call: the redirect address is a property of the client. */
export function createRoutexApi(environment: YaxiEnvironment): YaxiApi {
  const client = environment === 'integration' ? new RoutexClient({ url: new URL(INTEGRATION_URL) }) : new RoutexClient();
  return {
    async search(ticket, term) {
      const found = await client.search({
        ticket,
        filters: term.split(/\s+/).filter((part) => part !== '').map((part) => ({ term: part })),
        ibanDetection: false,
        limit: 20,
      });
      return found.map(info);
    },
    async info(ticket, bankId) {
      return info(await client.info(ticket, bankId));
    },
    setRedirectUri(uri) {
      client.setRedirectUri(uri);
    },
    async registerRedirect(input) {
      return (await client.registerRedirectUri(input)).toString();
    },
    async accounts({ ticket, bankId }) {
      return step(await client.accounts({ ticket, credentials: { connectionId: bankId }, recurringConsents: true, fields: Object.values(AccountField) }));
    },
    async confirmAccounts({ ticket, context }) {
      return step(await client.confirmAccounts({ ticket, context }));
    },
    async transactions({ ticket, connectionData }) {
      return step(await client.transactions({ ticket, connectionData }));
    },
    async balances({ ticket, connectionData, account }) {
      return step(await client.balances({ ticket, connectionData, account }));
    },
  };
}
