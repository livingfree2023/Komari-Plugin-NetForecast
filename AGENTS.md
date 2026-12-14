# AGENTS.md

Conventions for coding agents working on NetForecast, a Komari plugin that forecasts traffic and quota exhaustion.

## 1. Layout: change every copy

1. Server logic exists twice: `src/*.ts` (typed source, checked by `tsc`) and the hand-maintained `script.js` (what Komari actually runs, Goja runtime). `script.js` is NOT built from `src/`. Change both.
2. Daily aggregation (`aggregateDailyFromRecords` and its helpers) is duplicated in `pages/public.html` and `pages/admin.html`. Change both.
3. Specs and task lists for features live in `specs/<date>-<feature>/` (`SPEC.md`, `TASKS.md`).

## 2. Traffic rules (do not "fix" these)

1. Counter drops (current < previous) are treated as a reset and counted from 0. This is deliberate: it keeps traffic right after an agent reinstall. Never remove this branch.
2. Komari 1.6.2 returns today's unfinished daily row with `net_total_down = 0` and `net_total_up = 0`. Only that trailing (newest) 0/0 row is missing data and is skipped. A 0/0 row followed by real counters is a reinstall.
3. The 7-day and 14-day daily averages are plain means (no recency weighting) over past complete days with traffic, across billing resets. Status and alerts use the 7-day average only.
4. Background (cron) sampling reads the flat raw `net_total_up` / `net_total_down` fields and skips nodes whose `traffic_cycle_mode` is set and is not `"agent"`.

## 3. Komari API compatibility

1. `/api/records/load` and `/api/recent` return raw NIC counters, including on the next Komari release (metricstore + trafficledger).
2. Live status APIs (`common:getNodesLatestStatus`, websocket) on the next release return ledger cycle totals for nodes whose traffic mode is not `"agent"`. Do not mix those into raw-counter math.

## 4. Checks

1. `npm ci` once.
2. `npm run check`: footer version matches `komari-plugin.json`, then `tsc --noEmit`.
3. `npm test`: Node test runner over `tests/*.test.cjs`.
4. `npm run test:browser`: Playwright theme check; run it when UI or themes change.

## 5. Releases

1. Prepare a release only when the maintainer (livingfree2023) explicitly authorizes it. Follow `.skills/release-check/SKILL.md`.
2. A release is a tag `vYY.MMDD.N` (e.g. `v26.1214.1`, maintainer's local date). Pushing the tag runs `.github/workflows/release.yml`, which builds `net-forecast.zip`, attaches it to the GitHub Release and commits the updated `v1.json` to `main`.
3. Version bump touches `package.json`, `package-lock.json`, `komari-plugin.json`, then `npm run sync:version` updates both page footers. Release notes go in `RELEASE_NOTES.md` (Chinese and English).
4. Never edit `v1.json` by hand or compute its SHA256 yourself; the workflow owns it.
5. Cloud agents cannot push tags (git and the refs API are both refused). Commit the bump and notes to `main`, then hand the maintainer the exact command:
   `git pull --ff-only origin main && git tag vYY.MMDD.N && git push origin vYY.MMDD.N`
6. Known quirk, do not change without the maintainer: `release.yml` also triggers on `release: [created, published]`, so one tag produces 3 runs and 3 `v1.json` commits.
