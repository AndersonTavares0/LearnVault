# ADR: Pulling the sync journal again from cursor 0 is always harmless

## Status

Accepted (2026-12-26). Refs #831. Extends [ADR 0005](0005-sync-journal-for-browser-writes.md).

## Context

Verified in the code (`crates/core/src/sync.rs`, `crates/core/src/study.rs`):

- A media id is a random UUID created by each installation, so a desktop lesson and the server's copy of it never share an
  id. An operation on unknown media is skipped, the cursor moves past it, and nothing applies it later.
- Recovering from that, from a restored server, from a course grant given back or from a change of account needs the same
  thing: reading the journal again. That was not safe. A repeated review rescheduled the card, a deleted conflict copy of a
  note came back, a note edited after a pull gained a copy of the text it had replaced, and an old delete removed a newer
  edit, which is lost for good on the device that wrote it because a pull never returns a device's own operations.
- Undoing a review only changed the local database. The review stayed on every other device.

## Decision

1. **Core rule.** Applying the journal again from cursor 0, entirely or in part, changes nothing. Every recovery uses that one
   path. A new payload kind or conflict rule must keep the property and is added to the test that applies a journal with every
   kind twice (`crates/core/tests/sync_replay.rs`).
2. **Reviews have an identity: owner, card, instant and grade.** A review already logged is ignored. Reviews are scheduled in
   the order they were made, not the order they arrived: a late one is inserted at its place and the later ones run again on
   top of it. A review made in a second that already has one for that card moves to the next free second, so two genuine
   reviews never share an identity. Two devices that give the same card the same grade in the same second count as one
   review, because nothing tells them apart from a repetition.
3. **A note version is handled once.** It is skipped when its conflict copy exists or has a tombstone, whatever the instants.
   Editing a synced note, or receiving a version with the text the note already has, records that tombstone too.
4. **Deletes follow the same last-write-wins rule in both directions.** A delete does not remove a note or card whose text is
   newer than it. It is never dated before the version it deletes, so a writer with a clock ahead cannot make its own
   delete lose. A bookmark is never edited, so its delete is final.
5. **Review undo is an operation.** `flashcard_review_undone { card_id, rating, reviewed_at }` removes that review, restores the
   state saved before it and runs the later reviews again. It records a tombstone (kind `flashcard_review`), so the undo may
   arrive before the review, twice, or in a replay. A manual reset starts a new schedule: an earlier review undone after it
   does not change the card. The local undo uses the same code and the same tombstone.
6. **The undo is accepted before it is sent.** An older peer refuses a whole batch, or a whole pull page, that contains an
   unknown kind. No client or server path writes this one until the protocol tells the two sides what the other understands.
7. **Media ids are matched on the desktop.** The server will list the media the user can open (id, course, relative path, size and
   content hash). The desktop pairs them one to one with its own, stores the pairs and translates ids when it pushes and
   pulls. No local path or fingerprint leaves the desktop, and the journal and the study rows keep their ids. When new pairs
   appear, the cursor goes back to 0 and rule 1 does the rest. The endpoint, the matcher and the map are later changes.

### Alternatives considered

| Alternative | Why it was rejected |
| --- | --- |
| Media ids derived from the content | Rewrites every stored key, and two copies of one file collide. |
| Sending local paths or fingerprints to the server | Reveals local files with no gain: the desktop can do the same comparison. |
| Keeping skipped operations in a local inbox | A second table and a second path to do what a replay already does. |
| Remembering every applied `op_id` on the device | Needs a new table, does not cover what was applied before it, and fails when a peer sends the same state under a new `op_id`. |
| Recomputing a card from its first review | Loses manual resets and any schedule that arrived without its reviews. |

## Consequences

- No migration: tombstones reuse `sync_tombstone`, and the state needed by the undo has been stored since schema version 25.
  For older reviews it is derived from the reviews that precede them.
- Devices that receive the same reviews in a different order now reach the same schedule.
- Each edit of a synced note leaves one small tombstone. The server prunes tombstones after 180 days (ADR 0005); it does not replay
  its own journal. The desktop does not prune them.
- Known limits:
  - A note edited after a pull by a version older than this one has no tombstone, so its first replay adds one copy of the
    replaced text.
  - Undone reviews from another device return once on the first replay, because no review-undo operation was sent before
    this change.
  - A delete sent by an older desktop with a slow clock can be dated before the text it meant to remove; the server ignores
    it and keeps the text.
  - A card kept because its edit is newer than an older delete is not recreated on devices that already applied the delete
    first; package 5 must queue a full card when keeping or editing it.
  - Unmarking a completed lesson does not survive a replay of the journal, because a position operation carrying the earlier
    completion flag is merged with `OR`.
  - A progress or preference change made in the same second as a pulled one can be replaced by it (local writes are now
    stamped strictly newer than what they replace). The rule holds between devices with reasonable clocks, as every
    last-write-wins rule here does.

## Validation and rollback

- Core tests: a journal with every kind applied twice, in full and one operation at a time, leaves an identical database; the
  same after local edits, deletes, an undo and a reset; every review of a history undone at every point of arrival gives the
  schedule of a history without it; reviews in any order of arrival; the same second; accounts stay isolated.
- Independent review of persistence and sync semantics before merge.
- Rollback: reverting the code is safe. An older version ignores the new tombstones, and no journal contains the new kind until
  something sends it.
