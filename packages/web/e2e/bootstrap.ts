/**
 * An owner with a set-up organization, made through the API (the setup screens are covered by app.spec.ts): the browser
 * of a story then starts signed in with this session cookie.
 */
import type { Harness } from './harness.ts';

export interface Owner {
  readonly organizationId: string;
  readonly email: string;
  readonly password: string;
  readonly secret: string;
  readonly cookie: { name: string; value: string };
  /** A command as this owner, from outside the browser. */
  readonly command: <T = Record<string, unknown>>(name: string, input: unknown) => Promise<T>;
  /** The same, but a refusal is an answer, not an exception. */
  readonly attempt: (name: string, input: unknown) => Promise<{ status: number; body: any }>;
}

export async function bootstrapOwner(harness: Harness, email = 'inhaber@example.test'): Promise<Owner> {
  const base = harness.origin;
  const password = 'ein-sehr-langes-passwort-2026';
  const json = { 'content-type': 'application/json', 'x-marie-request': '1' };
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> => {
    const response = await fetch(`${base}${path}`, { method: 'POST', headers: { ...json, ...headers }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return response;
  };

  const started = (await (await post('/api/setup', { setupToken: harness.setupToken, email, displayName: 'Maria Muster', password, organizationName: 'Muster Beratung', country: 'AT' })).json()) as { totp: { secret: string } };
  const secret = started.totp.secret;
  await post('/api/setup/confirm', { setupToken: harness.setupToken, code: harness.freshCode(secret) });
  const pending = (await (await post('/api/auth/sign-in', { email, password })).json()) as { pendingToken: string };
  const session = await post('/api/auth/second-factor', { pendingToken: pending.pendingToken, code: harness.freshCode(secret) });
  const sessionBody = (await session.json()) as { organization: { id: string } };
  const setCookie = session.headers.getSetCookie().find((value) => value.startsWith('marie_session=')) as string;
  const value = (setCookie.split(';')[0] as string).slice('marie_session='.length);

  const command = async <T>(name: string, input: unknown): Promise<T> => {
    const response = await post(`/api/commands/${name}`, input, { cookie: `marie_session=${value}`, origin: base, 'sec-fetch-site': 'same-origin' });
    return (await response.json()) as T;
  };
  const attempt = async (name: string, input: unknown): Promise<{ status: number; body: any }> => {
    const response = await fetch(`${base}/api/commands/${name}`, {
      method: 'POST',
      headers: { ...json, cookie: `marie_session=${value}`, origin: base, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify(input),
    });
    return { status: response.status, body: await response.json() };
  };
  const options = await command<{ knowledgeFrom: string; schemes: { key: string; defaults: Record<string, unknown> }[] }>('tax_profile.options', {});
  const standard = options.schemes.find((scheme) => scheme.key === 'AT:standard') as { key: string; defaults: Record<string, unknown> };
  await command('chart.install_country_template', { vatScheme: standard.key, on: options.knowledgeFrom });
  await command('tax_profile.set', { validFrom: options.knowledgeFrom, vatScheme: standard.key, ...standard.defaults });
  return { organizationId: sessionBody.organization.id, email, password, secret, cookie: { name: 'marie_session', value }, command, attempt };
}
