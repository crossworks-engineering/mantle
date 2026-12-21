/**
 * The Bulletin board's one setting: the feed link, a public share link of
 * the bulletin feed table on the source box (docs/bulletin.md). It is a box
 * setting, kept on the brain's own profile row as the search languages are
 * (no table of its own): read in any scope, written by a scope with the
 * settings area (the row rule, as PUT /api/settings/search-languages).
 */
import { eq } from 'drizzle-orm';
import { updateProfilePreferences, type ProfilePreferences } from '@mantle/content';
import { db, profiles } from '@mantle/db';
import { InputError } from '@mantle/std';

import { parseShareLink } from './link';

/** The key on the brain's profile preferences. */
export const BULLETIN_FEED_KEY = 'bulletinFeed';

/** The feed link this box reads, or null when none is set. */
export async function loadBulletinFeed(ownerId: string): Promise<string | null> {
  const [row] = await db
    .select({ preferences: profiles.preferences })
    .from(profiles)
    .where(eq(profiles.userId, ownerId))
    .limit(1);
  return parseShareLink(row?.preferences?.[BULLETIN_FEED_KEY])?.url ?? null;
}

/** Set the feed link (`''` clears it). A value that is not a public share
 *  link (`https://<box>/s/<token>`) is an InputError (the caller's 400).
 *  Returns the link as stored, or null when cleared. */
export async function saveBulletinFeed(ownerId: string, raw: unknown): Promise<string | null> {
  if (typeof raw !== 'string') {
    throw new InputError('feed must be a string: a public share link of a table, or "" to clear.');
  }
  const link = raw.trim() === '' ? null : parseShareLink(raw);
  if (raw.trim() !== '' && !link) {
    throw new InputError(
      `'${raw.slice(0, 200)}' is not a public share link. Use the table's share link, as https://<box>/s/<token>.`,
    );
  }
  await updateProfilePreferences(ownerId, {
    [BULLETIN_FEED_KEY]: link?.url ?? '',
  } as Partial<ProfilePreferences>);
  return link?.url ?? null;
}
