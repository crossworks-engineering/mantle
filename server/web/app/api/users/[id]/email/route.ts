import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import { requestMetaFrom } from '@/lib/audit';
import { changeLoginEmail } from '@/lib/login-email';
import { readJson } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  PATCH: {
    class: 'area',
    area: 'users',
    item: { none: 'manages the users area: the Admin step checks it' },
    audit: 'own',
  },
});

const IdParams = z.object({ id: z.string().uuid() });

/**
 * PATCH /api/users/:id/email { email }: an admin changes a login's email
 * (its sign-in name). Ends no session and keeps a company sign-in link; the
 * person is told. Rules: lib/login-email.ts.
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const id = IdParams.safeParse(await ctx.params);
  if (!id.success) return NextResponse.json({ error: 'Invalid user id.' }, { status: 400 });
  const body = (await readJson(req)) as { email?: unknown } | null;
  const done = await changeLoginEmail(id.data.id.toLowerCase(), body?.email, {
    actor: { id: user.actor.id, email: user.actor.email },
    meta: requestMetaFrom(req),
  });
  return done.ok
    ? NextResponse.json(done.body)
    : NextResponse.json(
        { error: done.error, ...(done.code ? { code: done.code } : {}) },
        { status: done.status },
      );
}
