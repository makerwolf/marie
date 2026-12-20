import { describe, expect, it } from 'vitest';
import { setupLink } from './setup-link.js';

describe('the setup link', () => {
  it('carries the token in the fragment', () => {
    expect(setupLink('http://127.0.0.1:3940', 'abc_DEF-123')).toBe('http://127.0.0.1:3940/setup#token=abc_DEF-123');
  });
  it('takes a public origin, with or without a trailing slash, and an IPv6 listen origin as given', () => {
    expect(setupLink('https://marie.example', 't')).toBe('https://marie.example/setup#token=t');
    expect(setupLink('https://marie.example/', 't')).toBe('https://marie.example/setup#token=t');
    expect(setupLink('http://[::1]:3940', 't')).toBe('http://[::1]:3940/setup#token=t');
  });
  it('never uses a query string and escapes what is not safe', () => {
    const link = setupLink('http://localhost:1', 'a b&c');
    expect(link).not.toContain('?');
    expect(link).toBe('http://localhost:1/setup#token=a%20b%26c');
  });
});
