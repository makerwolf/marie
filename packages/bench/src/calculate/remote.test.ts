import { describe, expect, it } from 'vitest';
import { remoteClient } from './remote.js';

describe('where the projects may go', () => {
  it('is Hetzner over https, with a token', () => {
    expect(remoteClient('https://inference.hetzner.com/v1', 'not-a-token').network).toBe('public');
    expect(() => remoteClient('https://inference.hetzner.com/v1', undefined)).toThrow(/MARIE_BENCH_TOKEN/u);
    expect(() => remoteClient('http://inference.hetzner.com/v1', 'not-a-token')).toThrow(/https/u);
  });

  it('is no other public host, also not one that looks alike', () => {
    for (const url of ['https://api.example.com/v1', 'https://inference.hetzner.com.example.com/v1', 'https://inference.hetzner.com:8443/v1', 'https://hetzner.com/v1']) expect(() => remoteClient(url, 'not-a-token')).toThrow(/may be sent to/u);
  });

  it('is a server of one\'s own, without a token', () => {
    expect(remoteClient('http://127.0.0.1:8000/v1', undefined).network).toBe('loopback');
    expect(remoteClient('http://192.168.1.20:8000/v1', undefined).network).toBe('private');
  });
});
