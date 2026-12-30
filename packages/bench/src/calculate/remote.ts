/**
 * The client for the calculator's projects at an OpenAI-compatible API. A public host has to stand in the list here: the owner allowed these projects, which are
 * invented, to go to Hetzner (2026-12-30), and to no other host. A server on this machine or in the own network needs no entry and no token.
 */
import { OpenAiClient } from '@marie/extraction';
import { networkOf, TOKEN_VARIABLE } from '../extractors/openai-vision.js';

export const PUBLIC_HOSTS: readonly string[] = ['inference.hetzner.com'];

export function remoteClient(baseUrl: string, token: string | undefined): OpenAiClient {
  const network = networkOf(baseUrl);
  if (network === 'public') {
    const { host } = new URL(baseUrl);
    if (!PUBLIC_HOSTS.includes(host)) throw new Error(`"${host}" is not a host these projects may be sent to (${PUBLIC_HOSTS.join(', ')})`);
    if (token === undefined || token === '') throw new Error(`the token is missing: set the environment variable ${TOKEN_VARIABLE} (never an argument)`);
  }
  return new OpenAiClient({ baseUrl, network, ...(token === undefined || token === '' ? {} : { token }) });
}
