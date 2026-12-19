import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { anyLoginCaller } from '@/lib/auth';
import { loadPreferencesFor, savePreferencesFor } from '@mantle/content';
import { AvatarPartsSchema } from '@/lib/avatar-schema';
import { readJson } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'self', scope: null, open: 'any' },
  PUT: {
    class: 'self',
    scope: null,
    open: 'any',
    item: { none: "the login's own things, not an item" },
  },
});

/**
 * A login's own time and look: its time zone, its locale and its avatar
 * (the seed and the builder's parts). Open to every login (`open: 'any'`,
 * anyLoginCaller), a member as an Admin user: the member's Profile screen
 * saves here (owner's word, 2026-12-18 and 2026-12-19). GET and PUT
 * /api/profile stay the Admin user's full form: they carry the memory
 * core's own keys too.
 *
 *   GET -> 200 { timezone, locale, avatarSeed, avatarParts, userId }
 *   PUT { loginId, timezone?, locale?, avatarSeed?, avatarParts? }
 *       -> 200 the same shape, as stored
 *       -> 403 { error, code: 'login-mismatch' }  `loginId` is not the login
 *                                                 of this session
 *       -> 400 a body that is not one, or a time zone or a locale the
 *              preferences refuse (InputError, the one table)
 *
 * Only these four keys: each is PERSONAL (none is in BRAIN_PREFERENCE_KEYS),
 * so the write lands on the login's own profile row only (savePreferencesFor,
 * and the profile rules hold it to its own row, mantle_profile_writable,
 * 0302). A key the body does not send is left as it is. The body names the
 * login the choice was made as, as the Desk's and the sounds' do, so a tab
 * left on one login never writes another's after the browser switched.
 */
export async function GET() {
  const login = anyLoginCaller();
  return NextResponse.json(personalOf(await loadPreferencesFor(login.loginId), login.loginId));
}

const Body = z.object({
  timezone: z.string().trim().min(1).max(120).optional(),
  locale: z.string().trim().min(1).max(64).optional(),
  // '' clears the seed (the header draws initials again).
  avatarSeed: z.string().trim().max(200).optional(),
  // {} clears the parts. Shape re-checked in projectAvatarParts.
  avatarParts: AvatarPartsSchema.optional(),
  // Optional here so a body naming no login is the 403 below, as one
  // naming another is.
  loginId: z.unknown().optional(),
});

export async function PUT(req: Request) {
  const login = anyLoginCaller();
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'timezone, locale, avatarSeed or avatarParts required' },
      { status: 400 },
    );
  }
  if (parsed.data.loginId !== login.loginId) {
    return NextResponse.json(
      { error: 'loginId is not the login of this session', code: 'login-mismatch' },
      { status: 403 },
    );
  }
  const { timezone, locale, avatarSeed, avatarParts } = parsed.data;
  const preferences = await savePreferencesFor(login.loginId, {
    ...(timezone !== undefined ? { timezone } : {}),
    ...(locale !== undefined ? { locale } : {}),
    ...(avatarSeed !== undefined ? { avatarSeed } : {}),
    ...(avatarParts !== undefined ? { avatarParts } : {}),
  });
  return NextResponse.json(personalOf(preferences, login.loginId));
}

/** The four keys of this route, and the login id (the avatar's fallback
 *  seed), out of a preferences read. */
function personalOf(prefs: Awaited<ReturnType<typeof loadPreferencesFor>>, userId: string) {
  return {
    timezone: prefs.timezone,
    locale: prefs.locale,
    avatarSeed: prefs.avatarSeed ?? null,
    avatarParts: prefs.avatarParts ?? null,
    userId,
  };
}
