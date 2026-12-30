import { appTrial, appTrialSql } from '@mantle/content/app-trial';
import { readSharedAppData } from '@mantle/tools';
import { NextResponse } from '@/server/http-compat';
import { ownerLoginCaller } from '@/lib/auth';
import {
  AppDbBody,
  appDbBodyError,
  appDbErrorResponse,
  readOnlyAppResponse,
} from '@/lib/app-db-broker-body';
import { routePolicy } from '@/lib/auth/route-declaration';
import { JSON_BODY_CEILING_BYTES } from '@/lib/body-limit';
import { readJson } from '@/lib/read-body';
import type { RouteParams } from '@/lib/route-params';
import { sharedAppKey } from '@/lib/shared-app-trial';

export const routeParams = { peer: 'uuid', id: 'uuid' } as const satisfies RouteParams;

/**
 * POST /api/shared/:peer/apps/:id/db-broker: host.db of the caller's own trial
 * run. It reads the app's data on the linked box, where that box decides
 * (readSharedAppData), and writes nothing there; or it reads and writes the
 * trial's throwaway file. It reaches no app's data here.
 */
export const policy = routePolicy({
  POST: {
    class: 'content',
    effect: {
      read: "a shared app's trial run: it writes only the trial's own throwaway file, and nothing of this brain",
    },
    open: 'owner',
    limits: { rateLimit: ['memberDbBroker'] },
  },
});

export async function POST(req: Request, ctx: { params: Promise<{ peer: string; id: string }> }) {
  const login = ownerLoginCaller();
  const { peer, id } = await ctx.params;
  const parsed = AppDbBody.safeParse(
    (await readJson(req, { empty: null, maxBytes: JSON_BODY_CEILING_BYTES })) ?? {},
  );
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: appDbBodyError(parsed.error) }, { status: 400 });
  }
  const trial = appTrial(login.loginId, sharedAppKey(peer, id));
  if (!trial) {
    return NextResponse.json(
      { ok: false, error: 'This preview has ended. Open it again.' },
      { status: 404 },
    );
  }
  const { data } = parsed;
  if (trial.sourceWs !== null) {
    if (data.op !== 'query') {
      return readOnlyAppResponse(
        'This is a preview, so it saves nothing. Install the app to use it.',
      );
    }
    const res = await readSharedAppData(
      login.brainId,
      { peerId: peer, appId: id, ws: trial.sourceWs || undefined },
      { sql: data.sql, params: data.params },
    );
    return NextResponse.json(res.ok ? { ok: true, output: res.rows } : res);
  }
  try {
    return NextResponse.json({ ok: true, output: await appTrialSql(trial, data) });
  } catch (err) {
    return appDbErrorResponse(err, 'shared-app-trial');
  }
}
