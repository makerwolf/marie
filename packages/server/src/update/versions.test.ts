import { describe, expect, it } from 'vitest';
import { compareRelease, compareVersions, isReleaseTag } from './versions.js';

describe('release tags', () => {
  it.each([
    ['v2026.12.0', true],
    ['v2026.12.0-alpha.4', true],
    ['v2026.1.10-beta.2', true],
    ['2026.12.0', false],
    ['v2026.12', false],
    ['v2026.12.0-rc.1', false],
    ['v2026.12.0-alpha', false],
    ['v2026.12.0\n', false],
    ['v2026.12.0-alpha.4; rm -rf /', false],
    ['local-abc123', false],
  ])('%s is a tag: %s', (tag, expected) => {
    expect(isReleaseTag(tag)).toBe(expected);
  });
});

describe('comparing versions as release-lib.sh does', () => {
  it.each([
    ['v2026.12.0-alpha.4', 'v2026.12.0-alpha.5', -1],
    ['v2026.12.0-alpha.5', 'v2026.12.0-alpha.4', 1],
    ['v2026.12.0-alpha.9', 'v2026.12.0-alpha.10', -1],
    ['v2026.12.0-alpha.4', 'v2026.12.0-beta.1', -1],
    ['v2026.12.0-beta.3', 'v2026.12.0', -1],
    ['v2026.12.0-alpha.4', 'v2026.12.0', -1],
    ['v2026.12.0', 'v2026.12.0-beta.9', 1],
    ['v2026.12.0', 'v2026.12.1-alpha.1', -1],
    ['v2026.12.9', 'v2026.12.10', -1],
    ['v2026.9.0', 'v2026.10.0', -1],
    ['v2026.12.3', 'v2027.1.0', -1],
    ['v2026.12.0', 'v2026.12.0', 0],
    ['v2026.12.0-alpha.4', 'v2026.12.0-alpha.4', 0],
  ] as const)('%s against %s is %i', (a, b, expected) => {
    expect(compareVersions(a, b)).toBe(expected);
  });

  it('gives nothing when one side is no tag', () => {
    expect(compareVersions('local-1', 'v2026.12.0')).toBeUndefined();
    expect(compareVersions('v2026.12.0', undefined)).toBeUndefined();
  });

  it('says how a release stands to the installation', () => {
    expect(compareRelease('v2026.12.0-alpha.4', 'v2026.12.0-alpha.5')).toBe('newer');
    expect(compareRelease('v2026.12.0', 'v2026.12.0')).toBe('same');
    expect(compareRelease('v2026.12.1', 'v2026.12.0')).toBe('older');
    expect(compareRelease('local-1', 'v2026.12.0')).toBe('uncomparable');
    expect(compareRelease(undefined, 'v2026.12.0')).toBe('uncomparable');
    expect(compareRelease('v2026.12.0', undefined)).toBe('unknown');
  });
});
