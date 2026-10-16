/**
 * The one place this fork names a path outside its own tree.
 *
 * `physics/` is VREM's and lives at the repository root, not on the fork. It
 * was briefly merged into `repos/TREM-Lite/packages/core` and reverted (N2):
 * the fork is a read-only reference and this repository's gate never sees it,
 * so physics belongs beside the code that tests it. `web/src/intensity.ts`
 * already imports `../../physics/mmi` the same way; this fork simply sits four
 * directories deeper.
 *
 * Six levels up is ugly, and it is ugly exactly once — here — rather than at
 * every call site. Everything inside `vrem/` imports `./physics`.
 *
 * `physics/mmi.ts` imports nothing at all ("no runtime dependencies",
 * `physics/package.json`); `physics/shaking.ts` imports only `./mmi`; and
 * `physics/countdown.ts` imports only `./shaking` and the committed travel-time
 * table — data, not code — so this shim adds no dependency and resolves in a
 * checkout with no `bun install`.
 *
 * BUILD NOTE: Vite's dev server blocks files outside its detected workspace
 * root, which for this fork is `apps/pc` (it holds `bun.lock`). Serving this
 * import in `vite dev` therefore needs the repository root added to
 * `server.fs.allow` in `packages/core/vite.config.ts`. Production builds are
 * unaffected: rollup resolves relative paths without that restriction.
 */
export * from "../../../../../../physics/mmi";
export * from "../../../../../../physics/shaking";
export * from "../../../../../../physics/countdown";
