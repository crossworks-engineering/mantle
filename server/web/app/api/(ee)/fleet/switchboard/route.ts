/**
 * The Switchboard's company switch (docs/switchboard.md), on the Control
 * Center:
 *  - GET: the switch, and each box's place, people, waiting lines and last
 *    connection.
 *  - PUT `{ on }`: open or close the chats between the boxes. The control
 *    service's next run tells every box.
 * The MCP tool is `control_switchboard`; turning it on is a person's act.
 * Not a CC, or without the edition switch: 404, with none of the code loaded.
 */
import { z } from 'zod';
import { InputError } from '@mantle/std';
import { NextResponse } from '@/server/http-compat';
import { ownerCaller } from '@/lib/auth';
import { ccOff } from '@/lib/control/env';
import { editionOff } from '@/lib/edition-off';
import { readBody } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'area', area: 'settings' },
  PUT: {
    class: 'area',
    area: 'settings',
    item: { none: "the Control Center's own switch: the Admin step checks it" },
  },
});

const Body = z.object({ on: z.boolean() }).strict();

async function state() {
  const { listSwitchboardBoxes, switchboardOn } = await import('@mantle/db/ee/switchboard');
  const [on, boxes] = await Promise.all([switchboardOn(), listSwitchboardBoxes()]);
  return NextResponse.json({ on, boxes });
}

export async function GET() {
  ownerCaller();
  return ccOff() ?? editionOff('switchboard') ?? state();
}

export async function PUT(req: Request) {
  ownerCaller();
  const off = ccOff() ?? editionOff('switchboard');
  if (off) return off;
  const { on } = await readBody(req, Body);
  const { setSwitchboardOn } = await import('@mantle/db/ee/switchboard');
  if (!(await setSwitchboardOn(on))) {
    throw new InputError('The control service has not started once on this box.');
  }
  return state();
}
