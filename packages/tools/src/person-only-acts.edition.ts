/**
 * The edition slot for person-only acts (docs/editions.md). Base ships this
 * file empty. An edition build replaces it, and only it, with the rows of
 * its own tools: each row is one act that only a person may do
 * (person-only-acts.ts, which appends these after base's rows).
 *
 * An edition adds rows here. A row can only tighten: it never removes or
 * changes a base row, and a second row on a tool refuses more, never less.
 */
import type { PersonOnlyAct } from './person-only-acts';

export const EDITION_PERSON_ONLY_ACTS: readonly PersonOnlyAct[] = [];
