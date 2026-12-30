/**
 * /signal/host.json: the basic security checks of the machine this brain runs
 * on, written once an hour by the updater from infra/host-check/host-check.sh
 * (README.md there). One shape, held twice: the box reads its own file with
 * it, and a Control Center holds a box's answer to it (docs/control-center.md,
 * "Security"). Each value is a word of a fixed list, a number, a date, or
 * null for "not known"; a value that does not fit is null, so a file or a
 * box's free text never reaches a screen or a model that reads one.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { HostCheck } from '@mantle/client-types';
import { signalDir } from './services';

/** `shape`, or null for anything else (also for a field that is missing). */
const orNull = <T extends z.ZodTypeAny>(shape: T) => shape.nullable().catch(null);
const isDate = (v: string) => !Number.isNaN(Date.parse(v));
const day = orNull(
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isDate),
);
const yes = orNull(z.boolean());
const count = orNull(z.number().int().min(0).max(1_000_000));
/** A part that is missing or no object reads as all "not known". */
const part = <T extends z.ZodRawShape>(shape: T) =>
  z.preprocess(
    (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {}),
    z.object(shape),
  );

const HostCheckShape = z.object({
  schema: z.literal(1),
  at: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    .refine(isDate),
  os: part({
    id: orNull(z.string().regex(/^[a-z][a-z0-9_-]{0,19}$/)),
    version: orNull(z.string().regex(/^\d{1,8}(\.\d{1,8}){0,3}( LTS)?$/)),
    supportEnds: day,
  }),
  firewall: part({
    tool: orNull(z.enum(['ufw', 'firewalld', 'nftables', 'iptables'])),
    state: orNull(z.enum(['on', 'partial', 'off'])),
  }),
  bans: part({
    tool: orNull(z.enum(['fail2ban', 'crowdsec', 'sshguard'])),
    state: orNull(z.enum(['on', 'off'])),
    ssh: yes,
    now: count,
  }),
  ssh: part({
    running: yes,
    password: yes,
    root: orNull(z.enum(['no', 'keys', 'yes'])),
  }),
  updates: part({
    auto: yes,
    waiting: count,
    security: count,
    checked: day,
    restart: yes,
    restartSince: day,
  }),
  ports: orNull(z.array(z.number().int().min(1).max(65_535)).max(40)),
  diskEncrypted: yes,
  clockSynced: yes,
  certEnds: day,
  guard: part({
    mode: orNull(z.enum(['off', 'watch', 'on'])),
    lists: yes,
  }),
});

/** A host check held to its shape, or null when it is not one. */
export function shapeHostCheck(value: unknown): HostCheck | null {
  const r = HostCheckShape.safeParse(value);
  return r.success ? r.data : null;
}

/** This box's last host check, or null: no updater, one that is older than
 *  the check, or the check switched off (MANTLE_HOST_CHECK=off). */
export function readHostCheck(): HostCheck | null {
  try {
    return shapeHostCheck(JSON.parse(readFileSync(join(signalDir(), 'host.json'), 'utf8')));
  } catch {
    return null;
  }
}
