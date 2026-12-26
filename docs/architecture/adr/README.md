# Architecture Decision Records

Durable architectural decisions for LearnVault. Each ADR records context, decisions taken, alternatives evaluated, and downstream consequences.

The reusable template is located at [`.agents/templates/adr.md`](../../../.agents/templates/adr.md). Architectural changes are submitted via pull requests and discussed on GitHub beforehand.

| ADR | Title | Status | Date |
| --- | --- | --- | --- |
| [0001](0001-reescrita-em-rust.md) | Rewrite LearnVault in Rust with shared core domain | Accepted | 2026-10-14 |
| [0002](0002-miniaturas-automaticas-de-cursos.md) | Generate course video thumbnails via client webview | Accepted | 2026-10-18 |
| [0003](0003-react-frontend.md) | Replace the Svelte SPA with a React SPA | Accepted | 2026-11-09 |
| [0004](0004-remote-course-roots.md) | Virtual course roots for remote sources | Accepted | 2026-11-14 |
| [0005](0005-sync-journal-for-browser-writes.md) | Journal browser writes and bound the sync log | Accepted | 2026-11-14 |
| [0006](0006-release-versioning-and-prerelease-retention.md) | Release versioning, pacing and pre-release retention | Accepted | 2026-11-17 |
| [0007](0007-sync-replay-from-zero.md) | Pulling the sync journal again from cursor 0 is always harmless | Accepted | 2026-12-26 |
