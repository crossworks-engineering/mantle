/**
 * The first line of an edition feature's route (docs/editions.md, "Edition
 * switches"): with the feature's switch off, the route answers 404, as on a
 * box with no such feature, before it loads any of the feature's code. A
 * route then imports its EE module lazily, so off, nothing of it is loaded.
 */
import { editionFeature } from '@mantle/config';
import { NextResponse } from '@/server/http-compat';

/** A 404 when the edition switch `key` is off, else null. */
export function editionOff(key: string): Response | null {
  return editionFeature(key) ? null : NextResponse.json({ error: 'not found' }, { status: 404 });
}
