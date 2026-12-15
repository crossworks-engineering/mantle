/**
 * The edition slot for feature switches (docs/editions.md). Base ships this
 * file empty. An edition build replaces it, and only it, to change the
 * DEFAULT of a base environment switch in FEATURES (features.ts): the value
 * a box gets when its `.env` says nothing. A box's own `.env` line still
 * wins, so a box can always turn a switch back.
 *
 * Environment switches only: a profile boolean or an optional service keeps
 * its own default and its own place to change it.
 *
 * It also registers the edition's own switches (EDITION_SWITCHES below).
 */
import type { EnvFeatureName } from './features';

export const EDITION_FEATURE_DEFAULTS: Readonly<Partial<Record<EnvFeatureName, boolean>>> = {};

/** One edition switch: its default when neither the box's .env nor the
 *  settings pack says (edition-switches.ts). */
export type EditionSwitch = Readonly<{ default: boolean; doc: string }>;

/**
 * The edition's own switches, one per edition feature, by key (a slug, as a
 * pack's `features` names it). Base registers none: a key not here is off on
 * every box (docs/editions.md, "Edition switches").
 */
export const EDITION_SWITCHES: Readonly<Record<string, EditionSwitch>> = {};
