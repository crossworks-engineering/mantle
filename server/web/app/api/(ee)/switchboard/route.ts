/**
 * This box's place on the Switchboard (docs/switchboard.md):
 *  - GET: in, out or off, its connection, and the other boxes.
 *  - PATCH `{ closed }`: the Admin takes this box out, or puts it back.
 * The MCP tool is `switchboard`; putting the box back is a person's act.
 */
import { z } from 'zod';
import { NextResponse } from '@/server/http-compat';
import { ownerCaller } from '@/lib/auth';
import { editionOff } from '@/lib/edition-off';
import { readBody } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'area', area: 'settings' },
  PATCH: {
    class: 'area',
    area: 'settings',
    item: { none: "this box's one place in the network: the Admin step checks it" },
  },
});

const Body = z.object({ closed: z.boolean() }).strict();

export async function GET() {
  ownerCaller();
  const off = editionOff('switchboard');
  if (off) return off;
  const { switchboardStatus } = await import('@mantle/content/ee/switchboard');
  return NextResponse.json(await switchboardStatus());
}

export async function PATCH(req: Request) {
  ownerCaller();
  const off = editionOff('switchboard');
  if (off) return off;
  const { closed } = await readBody(req, Body);
  const { closeSwitchboard, switchboardStatus } = await import('@mantle/content/ee/switchboard');
  await closeSwitchboard(closed);
  return NextResponse.json(await switchboardStatus());
}
