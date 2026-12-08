/**
 * The edition's own routes (docs/editions.md, "Base tests count base"): the
 * keys of the edition ledger, route-mcp-ledger.edition.json, which is empty
 * in base. Every route has a ledger line (route-mcp-ledger.test.ts), so that
 * file names each route an edition adds.
 *
 * A base test that pins base's routes by name or count leaves these out, so
 * an edition build passes it; the edition brings its own tests. A rule every
 * route must hold still reads them all.
 */
import EDITION_LEDGER from './route-mcp-ledger.edition.json' with { type: 'json' };

const KEYS: ReadonlySet<string> = new Set(Object.keys(EDITION_LEDGER.routes));

/** A route row's key, `METHOD pattern`, is one of the edition's. A HEAD row
 *  counts as its GET (the ledger names the GET). */
export function isEditionRoute(key: string): boolean {
  const at = key.indexOf(' ');
  const method = key.slice(0, at);
  return KEYS.has(`${method === 'HEAD' ? 'GET' : method}${key.slice(at)}`);
}
