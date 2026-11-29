import { describe, expect, it } from 'vitest';
import { apiError } from './api-error';

describe('apiError (T15)', () => {
  it('answers the code at its status, with its own text by default', async () => {
    const res = apiError('not_found');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not found', code: 'not_found' });
  });

  it('takes the route text, and a status of its own', async () => {
    const res = apiError('bad_input', 'invalid id');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid id', code: 'bad_input' });
    expect(apiError('conflict', 'busy', 423).status).toBe(423);
  });
});
