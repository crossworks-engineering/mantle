/**
 * The error codes (T15): one table, the status and text of each code, and
 * the one check that tells a fault (never its text out) from an error our
 * own code threw on purpose (its text kept).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ERROR_CODES,
  codeOfStatus,
  errorBody,
  faultText,
  isBusyShaped,
  isFault,
} from './error-codes';

describe('the code table', () => {
  it('names each code once, in snake case, with an HTTP status', () => {
    for (const [code, row] of Object.entries(ERROR_CODES)) {
      expect(code).toMatch(/^[a-z]+(_[a-z]+)*$/);
      expect(row.status).toBeGreaterThanOrEqual(400);
      expect(row.text.length).toBeGreaterThan(0);
    }
  });

  it('keeps the texts the routes send today', () => {
    expect(errorBody('not_found')).toEqual({ error: 'not found', code: 'not_found' });
    expect(errorBody('bad_input', 'invalid id')).toEqual({
      error: 'invalid id',
      code: 'bad_input',
    });
    expect(errorBody('internal')).toEqual({ error: 'internal error', code: 'internal' });
  });

  it('gives each status a code', () => {
    expect(codeOfStatus(400)).toBe('bad_input');
    expect(codeOfStatus(403)).toBe('forbidden');
    expect(codeOfStatus(404)).toBe('not_found');
    expect(codeOfStatus(409)).toBe('conflict');
    expect(codeOfStatus(413)).toBe('too_large');
    expect(codeOfStatus(429)).toBe('rate_limited');
    expect(codeOfStatus(503)).toBe('upstream');
    expect(codeOfStatus(500)).toBe('internal');
    expect(codeOfStatus(418)).toBe('failed');
  });
});

describe('isFault', () => {
  it('is a JavaScript bug', () => {
    expect(isFault(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(true);
    expect(isFault(new ReferenceError('x is not defined'))).toBe(true);
    expect(isFault(new RangeError('Invalid time value'))).toBe(true);
  });

  it('is a failed system call (its text carries paths and hosts)', () => {
    const enoent = Object.assign(new Error("ENOENT: no such file, open '/data/files/ab/cd'"), {
      errno: -2,
      code: 'ENOENT',
      syscall: 'open',
    });
    expect(isFault(enoent)).toBe(true);
  });

  it('is not an Error our code threw with a system call below it (T15 audit, LOW)', () => {
    const enoent = Object.assign(new Error("ENOENT: no such file, open '/data/files/ab/cd'"), {
      errno: -2,
      syscall: 'open',
    });
    expect(isFault(new Error('the file is gone: upload it again', { cause: enoent }))).toBe(false);
    // A bug below our own error is still a fault.
    expect(isFault(new Error('wrapped', { cause: new TypeError('x is undefined') }))).toBe(true);
  });

  it('is not a real SQLite constraint error (its text teaches the model the fix)', async () => {
    const { DatabaseSync } = (await import('node:sqlite')) as unknown as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
    };
    const db = new DatabaseSync(':memory:');
    db.exec('create table t (a text unique)');
    db.exec("insert into t values ('x')");
    let unique: unknown;
    try {
      db.exec("insert into t values ('x')");
    } catch (err) {
      unique = err;
    }
    db.close();
    expect(String((unique as Error).message)).toMatch(/UNIQUE constraint failed/);
    expect(isFault(unique)).toBe(false);
  });

  it('is not an error our code threw on purpose, nor a parse error of the caller', () => {
    expect(isFault(new Error('the query returned more than 500 rows: add a LIMIT'))).toBe(false);
    let parse: unknown;
    try {
      JSON.parse('{nope');
    } catch (err) {
      parse = err;
    }
    expect(isFault(parse)).toBe(false);
    expect(isFault('a string')).toBe(false);
    expect(isFault(null)).toBe(false);
  });
});

describe('faultText', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs the raw text under a ref and gives the reader the ref only', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const text = faultText(new TypeError('secret /srv/path detail'), 'tool x');
    expect(text).toMatch(/^internal error \(ref [0-9a-f]{8}\); the details are in the server log$/);
    expect(text).not.toContain('/srv/path');
    const ref = /ref ([0-9a-f]{8})/.exec(text)![1]!;
    expect(String(log.mock.calls[0]![0])).toContain(`ref ${ref}`);
    expect(String(log.mock.calls[0]![0])).toContain('[tool x]');
  });
});

describe('isBusyShaped', () => {
  it('knows a held write by its class name or its Postgres code, also as a cause', () => {
    class BusyError extends Error {
      override name = 'BusyError';
    }
    expect(isBusyShaped(new BusyError('x'))).toBe(true);
    const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    expect(isBusyShaped(new Error('Failed query: ...', { cause: deadlock }))).toBe(true);
    expect(isBusyShaped(Object.assign(new Error('x'), { code: '23505' }))).toBe(false);
  });
});
