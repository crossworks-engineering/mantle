/**
 * /api/apps/[id]/publish — compile the draft and promote it to the live app.
 * This is the "Commit" action in the editor.
 *
 * It ALWAYS builds first. The published source and the published bundle have to
 * describe the same app, and the only way to guarantee that is to compile the
 * source we are about to publish rather than trust whatever artifact happens to
 * be staged. (Staged artifacts are invalidated on every source edit, so a stale
 * one can no longer be promoted — but committing from a fresh compile means the
 * two cannot diverge in the first place, rather than being caught after.)
 *
 * A failed compile fails the commit (422) and leaves the live app untouched.
 *
 * The MCP `app_publish` tool deliberately keeps the explicit build-then-publish
 * loop: agents want the compile errors as their own feedback step.
 *
 * Body (optional): `{ summary, confirmOtherAuthor, note }` (AppPublishBody,
 * @mantle/client-types). `summary`: the author's summary of the app (Journal v3
 * J9), kept until a new one is passed: appAuthorSummary's, as app_publish's
 * is. `confirmOtherAuthor`: the person has seen that another login changed
 * the draft last, or that no writer is recorded (AppDetail.draftUpdatedBy);
 * without it such a publish answers 409 `reason: 'draft_other_author'`
 * (publishApp's one guard, AppDraftOtherAuthorError, as app_publish's). With
 * no draft the summary is written alone (setAppAuthorSummary): a staged
 * rebuild is never promoted by this route without a draft. No model call
 * here: without one, the app's extract job writes it (server/api
 * extract/app-summary.ts). `note`: what changed, kept on the new version's
 * history row, as app_publish's note is.
 */
import { NextResponse } from '@/server/http-compat';
import { ownerCaller } from '@/lib/auth';
import { getApp, publishApp, setAppAuthorSummary } from '@mantle/content';
import { z } from 'zod';
import { appAuthorSummary, buildAndStageApp } from '@mantle/tools';
import { assertItemRight, PUBLISHED_SUMMARY_MAX_CHARS } from '@mantle/db';
import { readBody } from '@/lib/read-body';
import type { RouteParams } from '@/lib/route-params';
import { routePolicy } from '@/lib/auth/route-declaration';

/** The ids are uuids: any other names nothing, the params gateway's one
 *  404 before the handler (lib/route-params.ts). */
export const routeParams = { id: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  POST: {
    class: 'content',
    open: 'owner',
    item: { param: 'id', need: 'manage' },
  },
});

const PublishBody = z.object({
  summary: z.string().max(PUBLISHED_SUMMARY_MAX_CHARS).optional(),
  confirmOtherAuthor: z.boolean().optional(),
  note: z.string().max(500).optional(),
});

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const { id } = await ctx.params;

  const existing = await getApp(user.id, id);
  if (!existing) return NextResponse.json({ error: 'app not found' }, { status: 404 });
  // The caller's edit, before the draft is looked at: a reader is refused (403
  // item-workspace), not told "nothing to publish".
  await assertItemRight(id, 'edit');
  // The body after the item: a caller who may not edit it is told so first.
  const body = await readBody(req, PublishBody);
  const summary = await appAuthorSummary(user.id, id, body.summary);
  // Nothing staged: committing is a no-op, and building here would leave a
  // stray artifact behind for a draft that doesn't exist. An author's
  // summary still lands, alone: a staged rebuild is not promoted.
  if (!existing.draft) {
    if (!summary) return NextResponse.json({ app: existing });
    const app = await setAppAuthorSummary(user.id, id, summary);
    return NextResponse.json({ app: app ?? existing });
  }

  const outcome = await buildAndStageApp(user.id, id);
  if (!outcome) return NextResponse.json({ error: 'app not found' }, { status: 404 });
  if (!outcome.buildOk) {
    return NextResponse.json(
      { error: 'build failed', errors: outcome.errors, warnings: outcome.warnings },
      { status: 422 },
    );
  }

  // NoGreenBuildError and AppDraftOtherAuthorError answer 409 by the one table.
  const app = await publishApp(user.id, id, {
    summary,
    confirmOtherAuthor: body.confirmOtherAuthor === true,
    note: body.note,
  });
  if (!app) return NextResponse.json({ error: 'app not found' }, { status: 404 });
  return NextResponse.json({ app });
}
