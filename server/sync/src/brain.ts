/**
 * The sidecar's one road to the brain (Sync service plan M2): the brain's
 * /api/sidecar/* routes at SYNC_BRAIN_URL, with SYNC_TOKEN in
 * `x-mantle-sync-token`. The sidecar holds no database login and no master
 * key: its state, and the mail and events it fetched, go through here.
 *
 * No redirect is followed (the token must never reach another address).
 */
import { NET_TIMEOUTS, timeoutSignal } from '@mantle/std';

export const TOKEN_HEADER = 'x-mantle-sync-token';

/** A failure of the one message being read, not of the run: its source
 *  stream broke part way, or its upload passed its deadline. The run goes
 *  on past the message and tries it again later (mail-stream.ts Failures). */
export class MessageFault extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'MessageFault';
  }
}

export class BrainError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'BrainError';
  }
}

export type Brain = {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
  put<T>(path: string, body: unknown): Promise<T>;
  del<T>(path: string): Promise<T>;
  /** POST a raw byte stream (a drive file, rclone cat): its JSON answer.
   *  `signal` aborts it (the stream's source failed). */
  stream<T>(path: string, body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<T>;
};

function parseJson(text: string): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** A fetch to the brain that did not answer (down, a reset, a timeout):
 *  a BrainError of status 0, so a caller tells the brain's side from the
 *  mail server's. */
async function reach(go: () => Promise<Response>): Promise<Response> {
  try {
    return await go();
  } catch (err) {
    throw new BrainError(0, `the memory core did not answer: ${(err as Error).message}`);
  }
}

export function createBrain(opts: { url: string; token: string }): Brain {
  const base = opts.url.replace(/\/+$/, '');
  async function answer<T>(res: Response): Promise<T> {
    const text = await res.text();
    const parsed = parseJson(text);
    if (!res.ok) {
      const error =
        parsed && typeof parsed === 'object' && 'error' in parsed
          ? String((parsed as { error: unknown }).error)
          : `the memory core answered ${res.status}`;
      throw new BrainError(res.status, error);
    }
    return parsed as T;
  }
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await reach(() =>
      fetch(`${base}${path}`, {
        method,
        headers: {
          [TOKEN_HEADER]: opts.token,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: timeoutSignal(NET_TIMEOUTS.syncBrain),
      }),
    );
    return answer<T>(res);
  }
  return {
    stream: async (path, body, signal) => {
      const deadline = timeoutSignal(NET_TIMEOUTS.syncFile);
      try {
        const res = await reach(() =>
          fetch(`${base}${path}`, {
            method: 'POST',
            headers: { [TOKEN_HEADER]: opts.token, 'content-type': 'application/octet-stream' },
            body,
            // A streamed request body (Bun and undici both take it).
            duplex: 'half',
            redirect: 'error',
            signal: AbortSignal.any([signal, deadline]),
          } as RequestInit),
        );
        return await answer(res);
      } catch (err) {
        // This one upload ran past its deadline (a very large file on a
        // slow source): the message's failure, not the brain's.
        if (deadline.aborted)
          throw new MessageFault('the upload passed its deadline', { cause: err });
        throw err;
      }
    },
    get: (path) => call('GET', path),
    post: (path, body) => call('POST', path, body),
    put: (path, body) => call('PUT', path, body),
    del: (path) => call('DELETE', path),
  };
}
