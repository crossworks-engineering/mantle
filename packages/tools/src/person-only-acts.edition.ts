/**
 * The edition slot for person-only acts (base docs/editions.md, "Person-only
 * acts"), as the Enterprise Edition fills it: the rows of the Control
 * Center's tools and the Switchboard's. person-only-acts.ts appends them after base's rows. A row
 * only refuses, so these tighten the gate and change no base row.
 *
 * person-only-acts.edition.test.ts holds these rows by name.
 */
import type { PersonOnlyAct } from './person-only-acts';

const FLEET_SCREEN = "on the Control Center's Fleet screen";

export const EDITION_PERSON_ONLY_ACTS: readonly PersonOnlyAct[] = [
  {
    // On a Control Center only (the tool exists nowhere else).
    tool: 'control_ban',
    param: 'archive',
    agentValue: false,
    why: 'an archive is a permanent disable on every linked box: no lift undoes it, only a box Admin by hand',
    where: FLEET_SCREEN,
  },
  {
    // On a Control Center only (the tool exists nowhere else): the draft is
    // an agent's, the send a person's (owner, 2026-11-21).
    tool: 'control_broadcast',
    param: 'send',
    agentValue: false,
    why: 'one send reaches every person in the fleet, in the Announcements chat on every box, with a push',
    where: FLEET_SCREEN,
  },
  {
    // On a Control Center only: POST /api/fleet/invite, no tool.
    tool: 'control_user_invite',
    why: 'an invite is a way into a box: a person at the CC asks for it, with their own password',
    where: FLEET_SCREEN,
  },
  {
    // On a Control Center only: closing it is an agent's too, opening not.
    tool: 'control_switchboard',
    param: 'on',
    agentValue: false,
    why: "on opens every box of the company to the chat lines and files of the other boxes' people",
    where: FLEET_SCREEN,
  },
  {
    tool: 'switchboard',
    param: 'closed',
    agentValue: true,
    why: "opening the box again puts its people on every other box's list, against its Admin's own choice",
    where: 'in Settings',
  },
];
