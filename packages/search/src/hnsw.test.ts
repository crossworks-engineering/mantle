import { describe, expect, it } from 'vitest';
import { relaxedScanOfVersion } from './hnsw';

describe('relaxedScanOfVersion', () => {
  it('is on for pgvector 0.8.0 and later', () => {
    expect(relaxedScanOfVersion('0.8.0')).toBe(true);
    expect(relaxedScanOfVersion('0.8.5')).toBe(true);
    expect(relaxedScanOfVersion('0.10.1')).toBe(true);
    expect(relaxedScanOfVersion('1.0.0')).toBe(true);
  });

  it('is off for an older pgvector', () => {
    expect(relaxedScanOfVersion('0.7.4')).toBe(false);
    expect(relaxedScanOfVersion('0.5.1')).toBe(false);
  });

  it('is off when there is no version to read', () => {
    expect(relaxedScanOfVersion(null)).toBe(false);
    expect(relaxedScanOfVersion(undefined)).toBe(false);
    expect(relaxedScanOfVersion('')).toBe(false);
    expect(relaxedScanOfVersion('dev')).toBe(false);
  });
});
