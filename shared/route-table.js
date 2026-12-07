// @ts-check
'use strict';
// The local server's routes in one table (server.js and the route modules in shared/routes/ fill it). A path is
// matched exactly, a prefix by its start; a route that takes one method only doesn't match any other, so the
// request ends as a 404 like an unknown path.

/** A request's URL as the server parses it: a repeated parameter keeps only its last value. */
/** @typedef {Omit<import('url').UrlWithParsedQuery, 'query' | 'pathname'> & { pathname: string, query: Record<string, string> }} RequestUrl */
/** @typedef {(req: import('http').IncomingMessage, res: import('http').ServerResponse, parsedUrl: RequestUrl) => unknown} RouteHandler */
/** @typedef {{ path?: string, prefix?: string, method?: string, handle: RouteHandler }} Route */

/** @param {Route[]} list */
function createRouteTable(list) {
  /** @type {Map<string, Route>} */
  const exact = new Map();
  /** @type {Route[]} */
  const prefixes = [];
  for (const r of list) {
    if (typeof r.handle !== 'function') throw new Error(`route ${r.path || r.prefix} has no handler`);
    if (r.path) {
      if (exact.has(r.path)) throw new Error(`route ${r.path} is registered twice`);
      exact.set(r.path, r);
    } else if (r.prefix) {
      prefixes.push(r);
    } else {
      throw new Error('a route needs a path or a prefix');
    }
  }
  for (const p of prefixes) {
    for (const path of exact.keys()) if (path.startsWith(/** @type {string} */ (p.prefix))) throw new Error(`route ${path} is hidden by the prefix ${p.prefix}`);
  }
  return {
    /** The route for this path and method, or null. */
    find(/** @type {string} */ pathname, /** @type {string} */ method) {
      const r = exact.get(pathname) || prefixes.find((p) => pathname.startsWith(/** @type {string} */ (p.prefix)));
      if (!r || (r.method && r.method !== method)) return null;
      return r;
    },
    /** every path and prefix, for tests */
    paths: () => [...exact.keys(), ...prefixes.map((p) => /** @type {string} */ (p.prefix))],
  };
}

module.exports = { createRouteTable };
