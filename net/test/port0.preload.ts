/**
 * Sets VREM_NET_PORT to 0 before ANY test module loads.
 *
 * Why a preload and not the per-file guards: bun evaluates a test file's
 * imports BEFORE its own module-level statements (ESM hoisting), so the
 * `process.env["VREM_NET_PORT"] ??= "0"` lines at the top of net.test.ts /
 * detect.test.ts / node.test.ts ran only after `src/index.ts` had already
 * read the default and bound 8787 — invisible while no NET was live, and an
 * EADDRINUSE suite failure the moment one was (the coordinator's NET-A).
 * This file runs before any test module, so the env is decided before any
 * import chain reaches Bun.serve. Port 0 asks the OS for a free port: the
 * suites cannot collide with a live server, or with each other. Suites that
 * need a specific port (node.test.ts's spawned child) still set their own.
 */
process.env["VREM_NET_PORT"] ??= "0";
