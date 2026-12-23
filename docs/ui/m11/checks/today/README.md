# Reproduce the Stage 0 captures

Run from the repository root with Node 26.8.2 or newer in the 26.x line, and the pnpm from the lockfile.

```sh
umask 022
pnpm install --frozen-lockfile
export PLAYWRIGHT_BROWSERS_PATH="$PWD/node_modules/.cache/m11-playwright"
pnpm --filter @taskville/web exec playwright install chromium --only-shell
pnpm --filter @taskville/web build
pnpm --filter @taskville/web exec playwright test -c ../../docs/ui/m11/checks/today/playwright.config.ts
```

The last command rebuilds the PNG set in [captures/today](../../captures/today/) and puts sanitized probe measurements under `node_modules/.cache/m11-capture-metrics`. It takes about ten minutes with one worker. The fixture advances in wall time. Each scene starts a new loopback engine and a fresh paired context. The walk frames come from one continuous replay. The permission POST is held open, then the synthetic caller closes its connection during teardown. The browser runs the ordinary production build from the local checkout, with the repository's SwiftShader e2e settings.

On a minimal Ubuntu image, place missing Chromium libraries in a temporary workspace directory with `apt download` and `dpkg-deb -x`, then add that directory's `usr/lib/x86_64-linux-gnu` to `LD_LIBRARY_PATH` for the run. This run needed `libnspr4`, `libnss3`, and `libasound2t64`. For `pnpm check`, obtain `jq`, `libjq1`, and `libonig5` the same way if jq is missing. Prepend the extracted `usr/bin` and `usr/lib/x86_64-linux-gnu` to the process's `PATH` and `LD_LIBRARY_PATH`, respectively.
