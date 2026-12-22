import { NextResponse } from '@/server/http-compat';
import { resolveSingleOwnerId } from '@mantle/db';
import { loadProfilePreferences, logoVersion } from '@mantle/content';
import { FRESH_APPEARANCE } from '@mantle/content-core/profile-projections';
import { feature } from '@mantle/config';
import { CACHE_CONTROL } from '@/lib/cache-control';
import { routePolicy } from '@/lib/auth/route-declaration';
import { EDITION_PACK } from '@/lib/system-manifest/manifest';
import { packBrand, packMarkVersions } from '@/lib/system-manifest/pack';

export const policy = routePolicy({
  GET: { class: 'area', area: 'users', public: true },
});

/**
 * GET /api/appearance — the brain's SYSTEM-WIDE appearance: colour theme, the
 * four fonts and their sizes, the avatar style. Deliberately unauthenticated
 * (in PUBLIC_PATHS).
 *
 * Why public: the client app is a separate origin after the carve and is
 * zero-secret, so it cannot read prefs from the DB — but it must know the
 * theme BEFORE first paint or every visitor gets a flash of the default theme
 * on a browser that has never stored the localStorage cache (which, on a
 * freshly migrated box, is everyone). client/web's blocking /env.js fetches
 * this server-side and stamps it into the document. Nothing here is sensitive:
 * it is the same branding any share link already renders publicly.
 *
 * It also carries the brain's IDENTITY — `siteName`, `peerName`, and whether a
 * logo has been uploaded. That is a deliberate widening, made 2026-08-21: the
 * sign-in screen has to know what brain it belongs to, and it runs before there
 * is a session to call the authenticated /api/shell with. A brain must be able
 * to say what it is before it asks who you are. Across a fleet of brains on
 * their own domains that is the difference between an identifiable login screen
 * and several identical ones — and it is the same branding a public share link
 * already renders, so it crosses no line this route had not already crossed.
 *
 * Only the logo's VERSION travels, never a key or a path: the bytes were always
 * public at /api/appearance/logo, and what the caller gains is the knowledge
 * that an upload exists. No other preference joins them — this stays branding.
 *
 * The settings pack (docs/editions.md) adds `productName`, the client's name
 * where the box has no site name, and fills the logo versions when the box
 * has no logo upload of its own (the bytes: /api/appearance/logo). It also
 * adds `productMarks`, the versions of the pack's product marks, which the
 * client shows in place of the MantleOS marks; null with none.
 *
 * Cached briefly — this is on the critical path of every full page load, and
 * branding changes seldom. An admin's change shows up within the window.
 */
export async function GET() {
  // Same SHAPE as the populated branch, always: a fresh install differs in its
  // values, never in its keys, so a client cannot come to depend on a field
  // that only appears once the brain is provisioned. The look is the
  // fresh-install one (FRESH_APPEARANCE), so the sign-up screen already wears
  // what the new brain will.
  const fresh = packBrand(EDITION_PACK, false);
  const empty = {
    siteName: null,
    peerName: null,
    productName: fresh.productName,
    productMarks: packMarkVersions(EDITION_PACK),
    logoVersion: fresh.logo?.version ?? null,
    logoDarkVersion: fresh.logoDark?.version ?? null,
    colorTheme: FRESH_APPEARANCE.colorTheme,
    fontLogo: null,
    fontTitle: null,
    fontUi: null,
    fontProse: null,
    fontSize: null,
    fontLogoSize: null,
    fontTitleSize: null,
    fontProseSize: null,
    avatarStyle: FRESH_APPEARANCE.avatarStyle,
    avatarTint: null,
    backgrounds: null,
    neatBackground: FRESH_APPEARANCE.neatBackground,
    defaultMode: null,
    shareNeat: true,
  };
  const headers = { 'Cache-Control': CACHE_CONTROL.public30s };

  // The whole body is fail-soft: resolveSingleOwnerId THROWS on a corrupt
  // no-anchor multi-user state (deliberately loud for workers), and a branding
  // endpoint must never turn that into a 500 — defaults, always.
  try {
    const ownerId = await resolveSingleOwnerId();
    // Fresh install, no account yet — defaults, not an error.
    if (!ownerId) return NextResponse.json(empty, { headers });
    const prefs = await loadProfilePreferences(ownerId);
    const pack = packBrand(EDITION_PACK, Boolean(prefs.logoKey || prefs.logoDarkKey));
    return NextResponse.json(
      {
        // Identity — see the header. These are BRAIN preferences (resolved to
        // the anchor row by loadProfilePreferences), so every admin sees the
        // one brand rather than their own.
        siteName: prefs.siteName ?? null,
        peerName: prefs.peerName ?? null,
        productName: pack.productName,
        productMarks: packMarkVersions(EDITION_PACK),
        // Presence + cache-busting version only; the bytes are already public.
        // No upload: the settings pack's logos, when it has them.
        logoVersion: logoVersion(prefs.logoKey) ?? pack.logo?.version ?? null,
        logoDarkVersion: logoVersion(prefs.logoDarkKey) ?? pack.logoDark?.version ?? null,
        colorTheme: prefs.colorTheme ?? null,
        fontLogo: prefs.fontLogo ?? null,
        fontTitle: prefs.fontTitle ?? null,
        fontUi: prefs.fontUi ?? null,
        fontProse: prefs.fontProse ?? null,
        fontSize: prefs.fontSize ?? null,
        fontLogoSize: prefs.fontLogoSize ?? null,
        fontTitleSize: prefs.fontTitleSize ?? null,
        fontProseSize: prefs.fontProseSize ?? null,
        avatarStyle: prefs.avatarStyle ?? null,
        avatarTint: prefs.avatarTint ?? null,
        backgrounds: prefs.backgrounds ?? null,
        neatBackground: prefs.neatBackground ?? null,
        defaultMode: prefs.defaultMode ?? null,
        shareNeat: feature('shareNeat', { prefs }),
      },
      { headers },
    );
  } catch {
    // Never fail a page load over branding.
    return NextResponse.json(empty, { headers });
  }
}
