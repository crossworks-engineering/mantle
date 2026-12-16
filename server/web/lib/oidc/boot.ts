/**
 * The boot step of company sign-in (docs/oidc-sign-in.md). Off: nothing,
 * no read and no write. On: one line, and the mode applied is recorded
 * (oidc_mode_state), so what follows runs only on a real switch.
 *
 * Into required (the last boot with company sign-in on applied optional, or
 * none did): every active login the rule refuses (hold.ts passwordRule: a
 * linked login, or an unlinked one that is not the original account or an
 * honoured outside person) has its sessions ended: its epoch bumped, its
 * device bearers revoked (the push relay told), each audited; its links and
 * keys kept. No password session from before the switch lives on, and
 * going back to optional later revives none. A plain restart in required
 * mode ends nothing (the per-request hold still refuses password sessions).
 * The mode is recorded only once every end succeeded, so a step that failed
 * runs again at the next boot.
 *
 * In required mode, a warning while some active logins are not linked, and
 * one naming how many outside marks keep a password.
 *
 * With the mode on, one line saying where the client secret comes from.
 * Setup (the screen is open, sign-in is off): one warning, no read and no
 * write, so a return to required is no switch, as a return from off is not.
 *
 * A Control Center may raise the mode in the setup row while the .env has no
 * mode line (0372, docs/oidc-sign-in.md). Web re-reads the row every 60
 * seconds, and at once after a raise (oidcApplyRow); when the mode word it
 * reads differs from the one its boot step last ran for, it runs this same
 * boot step for the new word, so a raise into required ends the sessions the
 * rule refuses as a boot into required does, once (oidc_mode_state records
 * it). The boot step and the re-reads run one at a time.
 */
import { env, oidcModeWord, type OidcModeWord } from '@mantle/config';
import { rereadOidcRow, runAsSystem } from '@mantle/db';
import { errorMessage, withRetry } from '@mantle/std';
import { log } from '@mantle/tracing';
import { endLoginSessions } from '@/lib/auth';
import { forgetRelayDevices } from '@/lib/push/store';
import { outsideHonoured, ruleOf } from './hold';
import { issuerKey, oidcSettings, type OidcOn } from './settings';
import { auditFireAndForget } from '@/lib/audit';
import { isControlCenter } from '@/lib/control/env';
import { activeLoginsWithLinks, appliedMode, recordAppliedMode, ssoSetupRow } from './store';

const BOOT_ATTEMPTS = 6;
const BOOT_RETRY_MS = 10_000;

/** Where the client secret comes from, once a boot step's own work is done:
 *  a read that fails here stops nothing. Never a value. */
async function logSecretSource(s: OidcOn): Promise<void> {
  if (s.clientSecret) return;
  try {
    const row = await ssoSetupRow();
    if (row?.secretEnc) {
      log('auth').info(
        `company sign-in: the client secret comes from the setup screen (set by login ${row.secretSetBy ?? 'gone'} at ${row.secretSetAt?.toISOString() ?? 'unknown'})`,
      );
    } else {
      log('auth').warn(
        'company sign-in: no client secret in the .env or from the setup screen: this box is a public client',
      );
    }
  } catch (err) {
    log('auth').warn(`company sign-in: could not read the setup row: ${errorMessage(err)}`);
  }
}

/** One line when SCIM is on, naming who made a token on the setup screen.
 *  Off: nothing, and no read while the mode word is off too. Not a Control
 *  Center: nothing, and SCIM's code is not loaded. */
export async function scimBootCheck(): Promise<void> {
  if (!isControlCenter()) {
    // A box that used SCIM before decision B loses it: say so once. The .env
    // and the setup row only, no SCIM code.
    const raw = (env('MANTLE_SCIM_TOKEN_HASH') ?? '').trim();
    const held =
      (raw !== '' && raw.toLowerCase() !== 'off') ||
      (raw === '' && oidcModeWord() !== 'off' && !!(await ssoSetupRow())?.scimTokenHash);
    if (held) {
      log('auth').warn(
        'SCIM is off: this box is not a Control Center (the edition switch control-center), so its SCIM token is not used. Point the provider at the Control Center, or remove the token (docs/scim.md).',
      );
    }
    return;
  }
  const { scimAutoLinkOn, scimOn } = await import('@/lib/scim/settings');
  if (!(await scimOn())) return;
  log('auth').info(
    `SCIM user provisioning is on at /scim/v2; auto-link by object id ${(await scimAutoLinkOn()) ? 'on' : 'off'}`,
  );
  if ((env('MANTLE_SCIM_TOKEN_HASH') ?? '').trim() !== '') return;
  const row = await ssoSetupRow();
  log('auth').info(
    `SCIM: the token was made on the setup screen (by login ${row?.scimSetBy ?? 'gone'} at ${row?.scimSetAt?.toISOString() ?? 'unknown'})`,
  );
}

/** The boot step and the row's re-reads, one at a time. */
let queue: Promise<void> = Promise.resolve();
/** The mode word the boot step last ran for (null: not yet). */
let stepRanFor: OidcModeWord | null = null;

function oneAtATime(work: () => Promise<void>): Promise<void> {
  const run = queue.then(work);
  queue = run.catch(() => {});
  return run;
}

/** The boot step of company sign-in, for the mode word now. */
export function oidcBootCheck(): Promise<void> {
  return oneAtATime(async () => {
    stepRanFor = oidcModeWord();
    await bootStep();
  });
}

/**
 * Web's re-read of the setup row (@mantle/db rereadOidcRow, which throws when
 * the word is now required and required cannot work: the one throw that
 * stops the process): when the mode word now differs from the one the boot
 * step last ran for, the boot step runs for it, as system(boot:oidc-check),
 * as at a boot. Every 60 seconds, and after a Control Center's raise
 * (control/sso-channel.ts). A step that throws (it could not read the logins,
 * so it ended nothing) is logged and runs again at the next re-read; a step
 * whose end of one login failed runs again at the next boot, as at boot. The
 * per-request hold refuses meanwhile. (At boot, oidcBootCheck notes the word
 * first: a step that throws there runs again at the next boot.)
 */
export function oidcApplyRow(): Promise<void> {
  return oneAtATime(async () => {
    await rereadOidcRow((text) => log('auth').warn(text));
    const now = oidcModeWord();
    if (now === stepRanFor) return;
    log('auth').info(`company sign-in: the mode is now ${now} (from the setup row)`);
    try {
      await runAsSystem('boot:oidc-check', () => bootStep());
      // Only once the step ran: a step that threw ended nothing (it could
      // not read the logins), so it runs again at the next re-read.
      stepRanFor = now;
    } catch (err) {
      // Logged, not thrown: only a mode that cannot work stops the process.
      log('auth').error(`company sign-in: the boot step for ${now} failed: ${errorMessage(err)}`);
    }
  });
}

async function bootStep(): Promise<void> {
  if (oidcModeWord() === 'setup') {
    log('auth').warn(
      'MANTLE_OIDC_MODE=setup: the setup screen is open and company sign-in is off. Set the mode back when the setup ends.',
    );
    return;
  }
  const s = oidcSettings();
  if (s.mode === 'off') return;
  log('auth').info(`company sign-in is ${s.mode} ("${s.label}")`);
  if (s.mode !== 'required') {
    if ((await appliedMode()) !== 'optional') await recordAppliedMode('optional');
    await logSecretSource(s);
    return;
  }
  // The database may not answer yet at container start: try again a few
  // times, so a switch to required does end the old sessions (the
  // per-request hold refuses them meanwhile).
  const logins = await withRetry(() => activeLoginsWithLinks(issuerKey(s.issuer)), {
    retries: BOOT_ATTEMPTS - 1,
    retryOn: () => true,
    delayMs: () => BOOT_RETRY_MS,
    onRetry: ({ retry, failure }) =>
      log('auth').warn(
        `company sign-in: the boot step could not read the logins (retry ${retry}): ${errorMessage(failure.error)}`,
      ),
  });
  // The gate's own rule (hold.ts ruleOf): a login whose password sessions
  // the gate lets act keeps them.
  const keeps = (l: (typeof logins)[number]) => ruleOf(s, l) === 'allow';
  const before = await appliedMode();
  if (before !== 'required') {
    let ended = 0;
    let failed = 0;
    for (const l of logins) {
      if (keeps(l)) continue;
      try {
        const routing: string[] = [];
        await endLoginSessions(l.loginId, { removedRoutingTokens: routing });
        // The push relay forgets the devices that went with the sessions.
        if (routing.length > 0) await forgetRelayDevices(routing);
        auditFireAndForget({
          actorId: l.loginId,
          actorEmail: l.email,
          action: 'auth.oidc_sessions_ended',
          detail: { reason: 'switch-to-required', from: before },
        });
        ended += 1;
      } catch (err) {
        failed += 1;
        // The per-request hold still refuses its password sessions; the
        // step runs again at the next boot (the mode is not recorded).
        log('auth').warn(
          `company sign-in: the sessions of login ${l.loginId} could not be ended at boot: ${errorMessage(err)}`,
        );
      }
    }
    if (ended > 0) {
      log('auth').info(
        `MANTLE_OIDC_MODE=required (was ${before ?? 'never on'}): ended the sessions of ${ended} logins that sign in with the company account or link first`,
      );
    }
    // A record that fails is logged, not thrown: as a failed end, the step
    // runs again at the next boot, never at a re-read (which would end the
    // sessions made since).
    if (failed === 0) {
      await recordAppliedMode('required').catch((err) =>
        log('auth').warn(
          `company sign-in: the switch to required could not be recorded: ${errorMessage(err)}`,
        ),
      );
    }
  }
  const unlinked = logins.filter((l) => !l.linked && !keeps(l)).length;
  if (unlinked > 0) {
    log('auth').warn(
      `MANTLE_OIDC_MODE=required: ${unlinked} of ${logins.length} active logins are not linked yet; each signs in with its password once and is asked to link (Settings > Users shows who)${s.outsideAllowed ? '' : '. Outside people cannot link: they are held until MANTLE_OIDC_OUTSIDE is on and an admin marks them'}`,
    );
  }
  // The outside marks the operator allows keep a password: said at every
  // boot, so the operator sees how far the policy reaches.
  const outside = logins.filter((l) => !l.owner && !l.linked && outsideHonoured(s, l)).length;
  if (outside > 0) {
    log('auth').warn(
      `MANTLE_OIDC_MODE=required: ${outside} active logins are marked outside people and keep their passwords (Settings > Users; MANTLE_OIDC_OUTSIDE=off refuses marks)`,
    );
  }
  await logSecretSource(s);
}
