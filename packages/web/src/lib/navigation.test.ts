import { describe, expect, it } from 'vitest';
import { isSafeRedirect } from './navigation';

describe('isSafeRedirect', () => {
  it('allows https and http on a loopback host only', () => {
    expect(isSafeRedirect('https://bank.example/consent?s=1')).toBe(true);
    expect(isSafeRedirect('http://localhost:3000/x')).toBe(true);
    expect(isSafeRedirect('http://127.0.0.1:3000/x')).toBe(true);
    expect(isSafeRedirect('http://bank.example/x')).toBe(false);
    expect(isSafeRedirect('javascript:alert(1)')).toBe(false);
    expect(isSafeRedirect('data:text/html,x')).toBe(false);
    expect(isSafeRedirect('/relative')).toBe(false);
    expect(isSafeRedirect('')).toBe(false);
  });
});
