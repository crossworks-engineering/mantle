/**
 * OAuth 2.1 authorization endpoint + consent screen.
 *
 * GET renders the consent page ("Allow Claude to access your Mantle brain") once
 * the owner is signed in; if they're not, it bounces to /login?next=… and comes
 * back. A member login connects too (docs/mcp-as-a-login.md);
 * a member that may not connect gets a plain refusal page (403). Its grant
 * carries the login's session epoch, and reads only its own workspaces. POST is the Allow/Deny
 * decision: Allow mints a single-use PKCE-bound code and 302s back to the
 * client's registered redirect_uri with code+state.
 *
 * This endpoint USES the Mantle session (unlike the other OAuth routes, which
 * self-authenticate) — it's the human-in-the-loop step. The consent form carries
 * a session-bound HMAC token so a forged cross-site POST can't auto-approve.
 *
 * An admin or member re-types their password to Allow, or a login linked to
 * a company account confirms with a fresh company sign-in (lib/oidc/fresh.ts): a
 * stolen session cookie alone must not approve a connector, whose refresh
 * tokens outlive the session. 10 tries a minute per login, counted before
 * the check. A password change, "sign out everywhere" and an admin's End sessions end
 * every grant of the login (endLoginSessions `endKeys`).
 *
 * Security: if client_id or redirect_uri is invalid we render an error and do
 * NOT redirect (never bounce a code to an unvalidated URI). No page here may
 * be framed (access matrix T12): a frame could dress the Allow step up as
 * something else. Allow and a wrong consent password are on the audit
 * trail (T11).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse } from '@/server/http-compat';
import { publicLoginItself, verifyPasswordForUse } from '@/lib/auth';
import { freshConsentStart } from '@/lib/oidc/flow';
import { consentBinding } from '@/lib/oidc/handoff';
import { passwordConfirms, spendConsentFresh, stepUpFor, type StepUp } from '@/lib/oidc/fresh';
import { adminFacts, type Login } from '@/lib/auth/login';
import { rateLimitLogin, rateLimitLoginRefund } from '@/lib/rate-limit';
import { requestOrigin } from '@/lib/auth-constants';
import { getClient, isRemoteMcpEnabled, mintAuthCode, DEFAULT_SCOPE } from '@/lib/mcp-oauth';
import { mcpTargetLogin } from '@/lib/mcp-auth';
import { foreignResource, printableResource } from '@/lib/mcp-resource';
import { auditFireAndForget, requestMetaFrom } from '@/lib/audit';
import { env } from '@mantle/config';
import type { LoginRole } from '@mantle/client-types/role-names';
import { CACHE_CONTROL } from '@/lib/cache-control';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'public', caller: 'publicLogin' },
  POST: {
    class: 'public',
    caller: 'publicLogin',
    item: { none: 'a public route: it judges its own credential' },
  },
});

type AuthorizeParams = {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope: string;
  responseType: string;
  /** An RFC 8707 `resource` value that names another server (or ''):
   *  the page says so, and the consent's audit row names its host. Never
   *  a refusal (lib/mcp-resource.ts). */
  foreignResource: string;
};

function readParams(sp: URLSearchParams, origin: string): AuthorizeParams {
  return {
    clientId: sp.get('client_id') ?? '',
    redirectUri: sp.get('redirect_uri') ?? '',
    state: sp.get('state') ?? '',
    codeChallenge: sp.get('code_challenge') ?? '',
    codeChallengeMethod: sp.get('code_challenge_method') ?? '',
    scope: sp.get('scope') || DEFAULT_SCOPE,
    responseType: sp.get('response_type') ?? '',
    foreignResource: foreignResource(sp.getAll('resource'), origin) ?? '',
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Every page this route renders: never cached, never framed (T12). */
const HTML_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'Cache-Control': CACHE_CONTROL.none,
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
} as const;

function htmlPage(html: string, status = 200): Response {
  return new Response(html, { status, headers: HTML_HEADERS });
}

function htmlError(message: string, status = 400): Response {
  return htmlPage(
    consentShell(`<h1>Can't connect</h1><p class="muted">${escapeHtml(message)}</p>`),
    status,
  );
}

/** Who consents: the brain (anchor) the grant is for, the login, and for a
 *  member the session epoch the grant is bound to. */
type Consenter = {
  ownerId: string;
  loginId: string;
  email: string;
  role: LoginRole;
  sessionEpoch: number | null;
  /** The epoch the session check verified (any role): the code is minted
   *  only if it is still the login's then (mintAuthCode). */
  consentEpoch: number;
};

/** Who is signed in: a login that may connect, a member that may not
 *  (refused with a page, not sent to /login: it is signed in, and a bounce
 *  would loop), or nobody. `login`: the login the pipeline answers at the
 *  handler's read (publicLoginItself: a public row, read after the switch
 *  and the client's validation). */
async function signedIn(login: Login | null): Promise<Consenter | 'member' | null> {
  if (!login) return null;
  // An Admin user (adminFacts: a public row enters no scope, so the row's
  // answer) consents for the brain; any other login as a member.
  if ((await adminFacts(login)).admin) {
    return {
      ownerId: login.brainId,
      loginId: login.loginId,
      email: login.email,
      role: 'admin',
      sessionEpoch: null,
      consentEpoch: login.sessionEpoch,
    };
  }
  const target = await mcpTargetLogin(login.loginId);
  if (!target) return 'member';
  return {
    ownerId: login.brainId,
    loginId: login.loginId,
    email: login.email,
    role: 'member',
    sessionEpoch: target.sessionEpoch,
    consentEpoch: login.sessionEpoch,
  };
}

const MEMBER_REFUSED =
  'MCP is not turned on for your login. Ask an admin of this memory core to turn it on in Settings, MCP.';

/** Bind the consent form to (user, client, redirect, challenge) so only a POST
 *  originating from the page we rendered to THIS signed-in user is honoured. */
function consentToken(userId: string, p: AuthorizeParams): string {
  const secret = env('SESSION_SECRET') ?? '';
  return createHmac('sha256', secret)
    .update(`${userId}:${p.clientId}:${p.redirectUri}:${p.codeChallenge}`)
    .digest('base64url');
}
function consentTokenValid(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Validate the request against the registered client. Returns the validated
 *  client name on success, or an error Response (which the caller returns). */
async function validate(p: AuthorizeParams): Promise<{ clientName: string } | Response> {
  if (p.responseType !== 'code') return htmlError('unsupported response_type (only "code")');
  if (!p.clientId) return htmlError('missing client_id');
  if (!p.codeChallenge || p.codeChallengeMethod !== 'S256') {
    return htmlError('PKCE with code_challenge_method=S256 is required');
  }
  const client = await getClient(p.clientId);
  if (!client) return htmlError('unknown client_id');
  if (!p.redirectUri || !client.redirectUris.includes(p.redirectUri)) {
    return htmlError('redirect_uri does not match a registered URI');
  }
  return { clientName: client.clientName || 'An application' };
}

export async function GET(req: Request) {
  if (!(await isRemoteMcpEnabled()))
    return htmlError('Remote MCP is not enabled on this Mantle.', 404);
  const url = new URL(req.url);
  const p = readParams(url.searchParams, requestOrigin(req));
  const validated = await validate(p);
  if (validated instanceof Response) return validated;

  const user = await signedIn(await publicLoginItself());
  if (user === 'member') return htmlError(MEMBER_REFUSED, 403);
  if (!user) {
    // Bounce through login, then return to this exact authorize request.
    const next = encodeURIComponent(url.pathname + url.search);
    return NextResponse.redirect(new URL(`/login?next=${next}`, requestOrigin(req)));
  }

  const token = consentToken(user.loginId, p);
  // Back from a fresh company sign-in: the code rides the form to Allow, or
  // the flow's reason why not.
  const stepUp = await stepUpFor(user.loginId);
  const freshCode = url.searchParams.get('fresh_code') ?? '';
  const failed = stepUp.kind === 'company' ? url.searchParams.get('oidc') : null;
  return htmlPage(
    consentPage(
      validated.clientName,
      p,
      token,
      user.email,
      user.role,
      { stepUp, freshCode },
      failed ? freshFailedText(stepUp, failed) : undefined,
    ),
  );
}

/** Why a fresh sign-in came back with no code. */
function freshFailedText(stepUp: StepUp, result: string): string {
  const label = stepUp.kind === 'company' ? stepUp.label : 'Company sign-in';
  return result === 'wrong-account'
    ? `That was another account. Confirm with the ${label} account linked to this login.`
    : `${label} did not confirm you. Try again.`;
}

/** The query string that brings a browser back to this request. */
function consentQuery(p: AuthorizeParams): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    state: p.state,
    code_challenge: p.codeChallenge,
    code_challenge_method: p.codeChallengeMethod,
    scope: p.scope,
  });
  if (p.foreignResource) q.set('resource', p.foreignResource);
  return q.toString();
}

/** Wrong (or missing) passwords at consent, per login, per minute. */
const CONSENT_PASSWORD_RATE = { max: 10, windowMs: 60_000 };

export async function POST(req: Request) {
  if (!(await isRemoteMcpEnabled()))
    return htmlError('Remote MCP is not enabled on this Mantle.', 404);
  const form = await req.formData();
  const get = (k: string) => {
    const v = form.get(k);
    return typeof v === 'string' ? v : '';
  };
  const p: AuthorizeParams = {
    clientId: get('client_id'),
    redirectUri: get('redirect_uri'),
    state: get('state'),
    codeChallenge: get('code_challenge'),
    codeChallengeMethod: get('code_challenge_method'),
    scope: get('scope') || DEFAULT_SCOPE,
    responseType: 'code',
    // The page we rendered carries the foreign value on, so a page shown
    // again (a wrong password) keeps the warning. Checked again here.
    foreignResource: foreignResource([get('resource')], requestOrigin(req)) ?? '',
  };
  const decision = get('decision');

  const validated = await validate(p);
  if (validated instanceof Response) return validated;

  const user = await signedIn(await publicLoginItself());
  if (user === 'member') return htmlError(MEMBER_REFUSED, 403);
  if (!user) return htmlError('your session expired — start the connection again', 401);

  if (!consentTokenValid(get('consent_token'), consentToken(user.loginId, p))) {
    return htmlError('consent could not be verified — start the connection again', 400);
  }

  const stepUp = await stepUpFor(user.loginId);
  // A linked login confirms with a fresh company sign-in: off to the
  // provider, and back to this page with a code for the form.
  if (decision === 'confirm' && stepUp.kind === 'company') {
    const start = freshConsentStart(
      { loginId: user.loginId, sessionEpoch: user.consentEpoch },
      consentQuery(p),
    );
    if (!start) return htmlError('this connection request is too long to confirm', 400);
    return NextResponse.redirect(start, { status: 302 });
  }

  // Deny → redirect back with an OAuth error (per spec), preserving state.
  if (decision !== 'allow') {
    const dest = new URL(p.redirectUri);
    dest.searchParams.set('error', 'access_denied');
    if (p.state) dest.searchParams.set('state', p.state);
    return NextResponse.redirect(dest, { status: 302 });
  }

  // Every login re-types its password to Allow, or a linked one confirms
  // with a fresh company sign-in (see the header).
  const bucket = `oauth-consent-pw:${user.loginId}`;
  const tries = rateLimitLogin(bucket, CONSENT_PASSWORD_RATE);
  const again = (
    message: string,
    status: number,
    reason: 'password' | 'password-change' | 'rate-limited',
  ) => {
    auditConsent(req, 'oauth.consent_failed', user, p, { reason });
    return htmlPage(
      consentPage(
        validated.clientName,
        p,
        consentToken(user.loginId, p),
        user.email,
        user.role,
        { stepUp, freshCode: '' },
        message,
      ),
      status,
    );
  };
  if (!tries.ok) {
    return again('Too many tries. Wait a minute, then try again.', 429, 'rate-limited');
  }
  const password = get('password');
  // The box password rule checks a password typed here too
  // (verifyPasswordForUse): one that fails it holds the login and grants
  // nothing (docs/policy.md). The fresh code is good for this login and
  // session epoch only (lib/oidc/fresh.ts).
  const confirmed = await spendConsentFresh(
    { loginId: user.loginId, sessionEpoch: user.consentEpoch },
    get('fresh_code'),
    consentBinding(p),
  );
  const checked = confirmed
    ? 'ok'
    : password && (await passwordConfirms(user.loginId))
      ? await verifyPasswordForUse(user.loginId, password)
      : 'wrong';
  if (checked === 'wrong') {
    return again(
      stepUp.kind === 'company'
        ? `Confirm with ${stepUp.label} to allow.`
        : 'That password is not right. Type your Mantle password to allow.',
      403,
      'password',
    );
  }
  rateLimitLoginRefund(bucket);
  if (checked === 'held') {
    return again(
      "Your password does not meet this box's password rule. Change it in Mantle first, then connect again.",
      403,
      'password-change',
    );
  }

  const code = await mintAuthCode({
    clientId: p.clientId,
    ownerId: user.ownerId,
    actorId: user.loginId,
    sessionEpoch: user.sessionEpoch,
    // The epoch the session check verified: the code is minted only if it
    // is still the login's.
    consentEpoch: user.consentEpoch,
    codeChallenge: p.codeChallenge,
    codeChallengeMethod: p.codeChallengeMethod,
    redirectUri: p.redirectUri,
    scope: p.scope,
  });

  if (!code) {
    return htmlError('your session ended — sign in and start the connection again', 401);
  }
  auditConsent(req, 'oauth.consent', user, p, { clientName: clippedName(validated.clientName) });

  const dest = new URL(p.redirectUri);
  dest.searchParams.set('code', code);
  if (p.state) dest.searchParams.set('state', p.state);
  return NextResponse.redirect(dest, { status: 302 });
}

/** A consent step on the trail: the login, the client, and where the code
 *  goes back to. */
function auditConsent(
  req: Request,
  action: 'oauth.consent' | 'oauth.consent_failed',
  user: Consenter,
  p: AuthorizeParams,
  extra: Record<string, unknown>,
): void {
  auditFireAndForget({
    actorId: user.loginId,
    actorEmail: user.email,
    action,
    method: 'POST',
    path: '/api/oauth/authorize',
    detail: {
      clientId: p.clientId,
      redirectHost: redirectHost(p.redirectUri),
      role: user.role,
      ...(p.foreignResource ? { resourceHost: resourceHost(p.foreignResource) } : {}),
      ...extra,
    },
    ...requestMetaFrom(req),
  });
}

// ── Consent page (standalone, themed inline — not the app shell) ──────────────

function consentShell(inner: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Connect to Mantle</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; min-height:100dvh; display:grid; place-items:center;
    background:#0b0b0e; color:#e7e7ea; font:15px/1.5 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif; }
  .card { width:min(420px,92vw); background:#16161b; border:1px solid #2a2a31; border-radius:14px;
    padding:28px 26px; box-shadow:0 10px 40px rgba(0,0,0,.4); }
  h1 { font-size:19px; margin:0 0 6px; }
  .muted { color:#9a9aa3; font-size:13.5px; }
  .who { margin:14px 0 18px; padding:12px 14px; background:#0f0f13; border:1px solid #26262d; border-radius:10px; font-size:13.5px; }
  .who b { color:#e7e7ea; }
  .host { font-size:16px; word-break:break-all; }
  .label { display:block; margin-bottom:4px; color:#74747d; font-size:12px; }
  .name { margin:0 0 18px; padding:10px 14px; border:1px dashed #33333b; border-radius:10px;
    color:#9a9aa3; font-size:13px; font-style:italic; word-break:break-word; }
  .scopes { margin:0 0 20px; padding-left:18px; color:#c4c4cc; font-size:13.5px; }
  .row { display:flex; gap:10px; }
  button { flex:1; padding:11px 14px; border-radius:10px; border:1px solid transparent;
    font-size:14px; font-weight:600; cursor:pointer; }
  .allow { background:#6d6df0; color:#fff; }
  .deny { background:transparent; color:#c4c4cc; border-color:#33333b; }
  .foot { margin-top:16px; color:#74747d; font-size:12px; }
  .pw { box-sizing:border-box; width:100%; margin:0 0 14px; padding:10px 12px; border-radius:10px;
    border:1px solid #33333b; background:#0f0f13; color:#e7e7ea; font-size:14px; }
  .err { margin:-6px 0 14px; color:#f08a8a; font-size:13px; }
  .warn { margin:0 0 18px; padding:12px 14px; border:1px solid #7a4a1e; border-radius:10px;
    background:#1f160d; color:#f0c48a; font-size:13px; word-break:break-word; }
</style></head><body><div class="card">${inner}</div></body></html>`;
}

/** Longest client name shown: a long one could push the host off a phone
 *  screen. */
const CLIENT_NAME_MAX = 60;

function clippedName(name: string): string {
  const flat = name.replace(/\s+/g, ' ').trim();
  return flat.length > CLIENT_NAME_MAX ? `${flat.slice(0, CLIENT_NAME_MAX)}...` : flat;
}

/** The host of a validated redirect_uri (registration takes https, or http
 *  on loopback), or the whole URI if it does not parse. */
function redirectHost(uri: string): string {
  try {
    return new URL(uri).host || uri;
  } catch {
    return uri;
  }
}

/** The host a foreign `resource` names, printable, or the value itself
 *  when it is not a URI. */
function resourceHost(value: string): string {
  try {
    return printableResource(new URL(value).host || value);
  } catch {
    return printableResource(value);
  }
}

/** How the form confirms the login: its password, a fresh company sign-in
 *  yet to come, or one that came back with its code. */
function stepField(
  confirm: { stepUp: StepUp; freshCode: string },
  h: (v: string) => string,
): string {
  const passwordField = (text: string) =>
    `<label class="muted" for="consent-password" style="display:block;margin-bottom:6px;">${text}</label>
    <input id="consent-password" class="pw" type="password" name="password" autocomplete="current-password" />`;
  if (confirm.stepUp.kind === 'password') {
    return passwordField('Type your Mantle password to allow');
  }
  if (confirm.freshCode) {
    return `<input type="hidden" name="fresh_code" value="${h(confirm.freshCode)}" />
    <p class="muted">Press Allow to finish.</p>`;
  }
  const label = h(confirm.stepUp.label);
  return confirm.stepUp.passwordToo
    ? `<p class="muted">Confirm with ${label} to allow. You sign in there again.</p>
    ${passwordField('Or type your Mantle password and press Allow')}`
    : `<p class="muted">Confirm with ${label} to allow. You sign in there again.</p>`;
}

/** The form's forward buttons: Allow, Confirm with the company's sign-in, or
 *  both while a password still confirms this login. */
function actionButtons(
  confirm: { stepUp: StepUp; freshCode: string },
  h: (v: string) => string,
): string {
  const allow = '<button class="allow" type="submit" name="decision" value="allow">Allow</button>';
  if (confirm.stepUp.kind === 'password' || confirm.freshCode) return allow;
  const button = `<button class="allow" type="submit" name="decision" value="confirm">Confirm with ${h(confirm.stepUp.label)}</button>`;
  return confirm.stepUp.passwordToo ? `${button}\n      ${allow}` : button;
}

function consentPage(
  clientName: string,
  p: AuthorizeParams,
  token: string,
  email: string,
  role: Consenter['role'],
  confirm: { stepUp: StepUp; freshCode: string },
  error?: string,
): string {
  const safeName = escapeHtml(clippedName(clientName));
  const h = (v: string) => escapeHtml(v);
  // The name is the client's own choice at open registration, so anyone can
  // call theirs "Claude", or write a sentence that reads like the host line
  // (access matrix T13). The host the code goes back to is not: it is the
  // validated redirect_uri, and it is what the person checks. So the host
  // alone heads the page and has its own box; the name sits apart, quoted
  // and labelled as the client's own words, in no sentence of ours.
  const returnHost = h(redirectHost(p.redirectUri));
  const scopes =
    role === 'admin'
      ? `<li>Read and write your notes, pages, tables, tasks, files, contacts and more</li>
    <li>Search your knowledge and act through your Mantle tools</li>`
      : `<li>Read what your login may read in this memory core, nothing more</li>
    <li>Create drafts in your own space, only if an admin allowed writing</li>`;
  const inner = `
  <h1>Connect ${returnHost} to Mantle</h1>
  <p class="muted">An app is asking for access to your Mantle memory core.</p>
  <div class="who"><span class="label">It sends you back to</span><b class="host">${returnHost}</b></div>
  <div class="name"><span class="label">The name it gave itself (anyone can choose any name)</span>&ldquo;${safeName}&rdquo;</div>
  ${
    p.foreignResource
      ? `<div class="warn" role="alert"><span class="label">This sign-in names another server</span><b class="host">${h(resourceHost(p.foreignResource))}</b><br />The app may hand the access it gets here to that server. Allow only if you trust ${h(resourceHost(p.foreignResource))} with this memory core.</div>`
      : ''
  }
  <div class="who">Signed in as <b>${h(email)}</b></div>
  <p class="muted" style="margin-bottom:6px;">This will allow it to:</p>
  <ul class="scopes">
    ${scopes}
  </ul>
  <form method="post" action="/api/oauth/authorize">
    <input type="hidden" name="client_id" value="${h(p.clientId)}" />
    <input type="hidden" name="redirect_uri" value="${h(p.redirectUri)}" />
    <input type="hidden" name="state" value="${h(p.state)}" />
    <input type="hidden" name="code_challenge" value="${h(p.codeChallenge)}" />
    <input type="hidden" name="code_challenge_method" value="${h(p.codeChallengeMethod)}" />
    <input type="hidden" name="scope" value="${h(p.scope)}" />
    ${p.foreignResource ? `<input type="hidden" name="resource" value="${h(p.foreignResource)}" />` : ''}
    <input type="hidden" name="consent_token" value="${h(token)}" />
    <input type="text" name="username" value="${h(email)}" autocomplete="username" hidden />
    ${stepField(confirm, h)}
    ${error ? `<p class="err" role="alert">${h(error)}</p>` : ''}
    <div class="row">
      <button class="deny" type="submit" name="decision" value="deny">Deny</button>
      ${actionButtons(confirm, h)}
    </div>
  </form>
  <p class="foot">Only allow this if you started this connection yourself and ${returnHost} is the address of the app you meant. You can disconnect anytime in Settings.</p>`;
  return consentShell(inner);
}
