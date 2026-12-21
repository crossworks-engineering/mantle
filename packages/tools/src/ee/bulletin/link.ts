/**
 * A public share link of a Mantle box: `https://<box>/s/<token>`. The
 * Bulletin board's feed is one (a shared table), and so is each of its
 * items (a shared page or present). docs/bulletin.md.
 */

/** A share token as a box mints it: URL-safe characters only. */
const TOKEN_RE = /^[A-Za-z0-9_-]{8,200}$/;

export type ShareLink = Readonly<{
  /** `https://box.example`: the box that serves the link. */
  origin: string;
  token: string;
  /** The link in its one written form: `<origin>/s/<token>`. */
  url: string;
}>;

/** The share link `raw` is, or null: an http(s) URL whose path is exactly
 *  `/s/<token>` (a trailing slash is fine), with no user or password. A
 *  query or a fragment is dropped. */
export function parseShareLink(raw: unknown): ShareLink | null {
  if (typeof raw !== 'string') return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  const token = /^\/s\/([^/]+)\/?$/.exec(u.pathname)?.[1];
  if (!token || !TOKEN_RE.test(token)) return null;
  return { origin: u.origin, token, url: `${u.origin}/s/${token}` };
}

/** `value` as an absolute http(s) URL, a relative one read against
 *  `origin`; null for any other scheme or a value that is not a URL. */
export function absoluteUrl(value: unknown, origin: string): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  let u: URL;
  try {
    u = new URL(value.trim(), `${origin}/`);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  return u.href;
}
