# Server performance budgets

`scripts/perf-benchmark.mjs` measures a release build of the server against a synthetic library of
300 courses and 3,001 files. It is run by hand on Linux, not in CI, because shared runners are too
noisy. It writes only under `~/.cache/learnvault-perf` and removes each run.

```sh
cargo build --release --locked -p learnvault-server
node scripts/perf-benchmark.mjs --server target/release/learnvault-server --idle-seconds 20 --samples 20
```

## Budgets for 1.0

Measured on December 30, 2026 on one desktop computer with an SSD, two runs each. The budget leaves
room for slower machines. A change that goes over it needs a reason in its pull request.

| Measure | Before | Now | Budget |
|---|---|---|---|
| Launch until ready (empty database) | 263–282 ms | 263–300 ms | 1 s |
| Catalog, 95th percentile | 18–19 ms | 18–19 ms | 60 ms |
| Search, 95th percentile | 2 ms | 2–3 ms | 20 ms |
| Check with no changes, time | 1.2 s | 0.6–0.7 s | 2 s |
| Check with no changes, written to disk | 24–26 MiB | 0 | 1 MiB |
| Idle CPU over 20 s | 0 s | 0 s | 0.1 s |
| Memory when idle | 20–23 MiB | 20 MiB | 60 MiB |
| Read calls to stream 8 MiB | 1,026 | 130 | 200 |

The check runs every five minutes and used to write one scan record per course each time. It now
writes only when something in the course changed.

## One database connection

Requests share one SQLite connection. A second one for reads was considered and not added: catalog
and search stay far below their budgets, and the check now holds the connection for less time. A
second connection would also have to be closed and reopened on every restore. The benchmark sends one
request at a time, so it does not measure many people using the server at once.
