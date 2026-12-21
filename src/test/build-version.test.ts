import { describe, expect, it } from 'vitest';
import { buildVersion, isDevVersion } from '../../scripts/lib/build-version.mjs';

describe('buildVersion', () => {
  it('keeps the package version for a release build', () => {
    expect(buildVersion('1.3.0', undefined, undefined)).toBe('1.3.0');
    expect(buildVersion('1.3.0', '', 'abcdef1234')).toBe('1.3.0');
  });

  it('adds the short commit for a dev build', () => {
    expect(buildVersion('1.3.0', 'dev', '4A2C9E1F00D')).toBe('1.3.0-dev.4a2c9e1');
    expect(buildVersion('1.3.0', 'dev', '4a2c9e1f00d\n')).toBe('1.3.0-dev.4a2c9e1');
  });

  it('refuses a dev build without a readable commit', () => {
    expect(() => buildVersion('1.3.0', 'dev', undefined)).toThrow();
    expect(() => buildVersion('1.3.0', 'dev', 'main')).toThrow();
  });
});

describe('isDevVersion', () => {
  it('matches only what a dev build stamps', () => {
    expect(isDevVersion('1.3.0-dev.4a2c9e1')).toBe(true);
    for (const version of ['1.3.0', '1.3.0-dev', '1.3.0-dev.4A2C9E1', '1.3.0-beta.1', '1.3.0-dev.4a2c9e1x']) expect(isDevVersion(version)).toBe(false);
  });
});
