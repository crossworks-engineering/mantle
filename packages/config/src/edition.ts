/**
 * The edition slot for feature switches (docs/editions.md). Base ships this
 * file empty. An edition build replaces it, and only it, to change the
 * DEFAULT of a base environment switch in FEATURES (features.ts): the value
 * a box gets when its `.env` says nothing. A box's own `.env` line still
 * wins, so a box can always turn a switch back.
 *
 * Environment switches only: a profile boolean or an optional service keeps
 * its own default and its own place to change it.
 */
import type { EnvFeatureName } from './features';

export const EDITION_FEATURE_DEFAULTS: Readonly<Partial<Record<EnvFeatureName, boolean>>> = {};
