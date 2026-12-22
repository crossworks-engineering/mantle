/**
 * The edition slot for colour themes (docs/editions.md). Base ships this
 * file empty. An edition build replaces it, and only it, with the edition's
 * own theme seeds (the shape of seeds.mjs). seeds.mjs appends them after
 * the base seeds, so `bun run themes:build` writes them into styles/themes.css
 * and the picker registry like any other theme.
 *
 * An edition adds themes. It never changes a base theme: an id a base seed
 * holds fails the generator (withEditionSeeds in seeds.mjs).
 */

/** @type {import('./seeds.mjs').ThemeSeed[]} */
export const EDITION_THEME_SEEDS = [];
