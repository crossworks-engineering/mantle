import { describe, expect, it } from 'vitest';
import { APP_PACKAGE_FORMAT, APP_PACKAGE_VERSION, isInt4, readPackageJson } from './app-package';

const pkg = (schemaVersion: unknown) => ({
  format: APP_PACKAGE_FORMAT,
  version: APP_PACKAGE_VERSION,
  app: { title: 'A' },
  code: { source: { entry: 'App.tsx', files: { 'App.tsx': 'export default () => null' } } },
  manifest: { sqlite: { schemaSql: 'create table t (a);', schemaVersion } },
});

describe('a version number from outside', () => {
  it.each([0, -1, 1.5, 2_147_483_648, '1', null])('refuses %p before anything is written', (v) => {
    expect(isInt4(v)).toBe(false);
    expect(() => readPackageJson(pkg(v))).toThrow(/manifest\.sqlite/);
  });

  it.each([1, 2_147_483_647])('takes %p', (v) => {
    expect(readPackageJson(pkg(v)).manifest.sqlite?.schemaVersion).toBe(v);
  });
});
