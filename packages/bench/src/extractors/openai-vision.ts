/**
 * `openai-vision`: the vision model of an OpenAI-compatible API (ADR-0063), for example the Hetzner Inference API. The token comes from the
 * environment variable `MARIE_BENCH_TOKEN` (read by the command line, never an argument) and is never printed or stored. A public host counts as `cloud`,
 * so the privacy guard of the runner keeps it away from every data set that is not synthetic.
 */
import { createOpenAiVision, type OpenAiNetwork, type OpenAiVisionOptions } from '@marie/extraction';
import type { Extractor } from '../extractor.js';

export const TOKEN_VARIABLE = 'MARIE_BENCH_TOKEN';

export type OpenAiBenchOptions = Partial<Omit<OpenAiVisionOptions, 'network'>>;

/** The network class of a base URL: loopback and private literals (and `localhost`) are local, everything else is a public host. */
export function networkOf(baseUrl: string): OpenAiNetwork {
  let host: string;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    throw new Error(`--base-url is not a valid URL: ${baseUrl}`);
  }
  if (host === 'localhost' || host === '[::1]' || /^127\./.test(host)) return 'loopback';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host) || /^\[f[cd]/i.test(host)) return 'private';
  return 'public';
}

export function createOpenAiVisionExtractor(options: OpenAiBenchOptions): Extractor {
  const { baseUrl, model, token } = options;
  if (baseUrl === undefined) throw new Error('openai-vision needs --base-url <url>, for example --base-url https://inference.hetzner.com/v1');
  if (model === undefined) throw new Error('openai-vision needs --model <id>');
  if (token === undefined || token === '') throw new Error(`openai-vision needs the token in the environment variable ${TOKEN_VARIABLE} (never as an argument)`);
  const network = networkOf(baseUrl);
  const extractor = createOpenAiVision({ ...options, baseUrl, model, token, network });
  return network === 'public' ? { ...extractor, host: new URL(baseUrl).hostname.toLowerCase() } : extractor;
}
