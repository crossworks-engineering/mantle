import { describe, expect, it } from 'vitest';
import { isT15Change } from './t15-change';

describe('isT15Change', () => {
  it('names an added code and the new word, nothing else', () => {
    const was = '404 application/json {"error":"not found"}';
    expect(isT15Change(was, '404 application/json {"error":"not found","code":"not_found"}')).toBe(
      true,
    );
    expect(
      isT15Change(
        '403 {"message":"part of the brain."}',
        '403 {"message":"part of the memory core."}',
      ),
    ).toBe(true);
    expect(isT15Change(was, '404 application/json {"error":"gone","code":"not_found"}')).toBe(
      false,
    );
    expect(isT15Change(was, '500 application/json {"error":"not found","code":"not_found"}')).toBe(
      false,
    );
    expect(isT15Change(was, was)).toBe(false);
  });
});
