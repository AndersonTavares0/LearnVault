import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { courseIdFromPath, readSchemaVersion, seedState, verifyState } from './desktop-smoke-state.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');

function createMinimalSchema(dbPath, version = 10) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE library (
        library_id TEXT PRIMARY KEY NOT NULL,
        available INTEGER NOT NULL CHECK (available IN (0, 1))
      );
      CREATE TABLE media (
        media_id TEXT PRIMARY KEY NOT NULL,
        library_id TEXT NOT NULL REFERENCES library (library_id),
        relative_path TEXT NOT NULL,
        relative_path_key TEXT NOT NULL,
        size INTEGER NOT NULL,
        mtime INTEGER NOT NULL,
        availability TEXT NOT NULL CHECK (availability IN ('available', 'missing')),
        UNIQUE (library_id, relative_path_key)
      );
      CREATE TABLE scan (
        scan_id INTEGER PRIMARY KEY,
        library_id TEXT NOT NULL REFERENCES library (library_id),
        status TEXT NOT NULL CHECK (status IN ('completed', 'failed')),
        completed_at INTEGER NOT NULL
      );
      CREATE TABLE study_state (
        owner_id TEXT NOT NULL,
        media_id TEXT NOT NULL REFERENCES media (media_id),
        position_seconds INTEGER NOT NULL DEFAULT 0,
        completed INTEGER NOT NULL CHECK (completed IN (0, 1)),
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, media_id)
      );
      CREATE TABLE study_note (
        note_id TEXT PRIMARY KEY NOT NULL,
        owner_id TEXT NOT NULL,
        media_id TEXT NOT NULL REFERENCES media (media_id),
        position_seconds INTEGER NOT NULL CHECK (position_seconds >= 0),
        content TEXT NOT NULL CHECK (length(trim(content)) > 0 AND length(content) <= 10000),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      PRAGMA user_version = ${version};
    `);
  } finally {
    db.close();
  }
}

test('courseIdFromPath is deterministic and uses course- prefix UUID v5 format', () => {
  const first = courseIdFromPath('/tmp/synthetic-course');
  const second = courseIdFromPath('/tmp/synthetic-course');
  assert.equal(first, second);
  assert.match(first, /^course-[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(first, courseIdFromPath('/tmp/other-course'));
});

test('seedState and verifyState preserve course config, progress, notes, and read-only course', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lv-desktop-smoke-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const courseDir = path.join(dir, 'synthetic-course');
  const dbPath = path.join(dir, 'learnvault.sqlite');
  const configPath = path.join(dir, 'library.json');
  createMinimalSchema(dbPath, 10);

  const courseFs = mkdtempSync(path.join(dir, 'course-'));
  writeFileSync(path.join(courseFs, '01-intro.mp4'), 'synthetic lesson\n');

  const seeded = seedState({
    dbPath,
    configPath,
    coursePath: courseFs,
    positionSeconds: 95,
    noteContent: 'Keep this note across upgrade',
  });
  assert.equal(seeded.schemaVersion, 10);
  assert.equal(readSchemaVersion(dbPath), 10);

  const verified = verifyState({
    dbPath,
    configPath,
    coursePath: courseFs,
    lessonSha256: seeded.lessonSha256,
    positionSeconds: 95,
    noteContent: 'Keep this note across upgrade',
    minSchemaVersion: 10,
  });
  assert.equal(verified.courseId, seeded.courseId);
  assert.equal(verified.schemaVersion, 10);
  assert.equal(verified.backupCreated, false);

  assert.ok(courseDir !== courseFs);
});

test('verifyState requires a pre-migration backup when schema version increases', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lv-desktop-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const courseDir = mkdtempSync(path.join(dir, 'course-'));
  writeFileSync(path.join(courseDir, '01-intro.mp4'), 'synthetic lesson\n');
  const dbPath = path.join(dir, 'learnvault.sqlite');
  const configPath = path.join(dir, 'library.json');
  createMinimalSchema(dbPath, 10);

  const seeded = seedState({ dbPath, configPath, coursePath: courseDir });

  // Simulate schema bump without backup: must fail.
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA user_version = 11;');
  db.close();
  assert.throws(
    () =>
      verifyState({
        dbPath,
        configPath,
        coursePath: courseDir,
        lessonSha256: seeded.lessonSha256,
        minSchemaVersion: 10,
      }),
    /without creating a pre-migration backup/,
  );

  // Add the expected backup file: must pass.
  writeFileSync(path.join(dir, 'learnvault.sqlite.backup-10-1700000000'), 'backup');
  const verified = verifyState({
    dbPath,
    configPath,
    coursePath: courseDir,
    lessonSha256: seeded.lessonSha256,
    minSchemaVersion: 10,
  });
  assert.equal(verified.schemaVersion, 11);
  assert.equal(verified.backupCreated, true);
});

test('verifyState fails on lost note, altered progress, or modified course directory', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lv-desktop-fail-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const courseDir = mkdtempSync(path.join(dir, 'course-'));
  writeFileSync(path.join(courseDir, '01-intro.mp4'), 'synthetic lesson\n');
  const dbPath = path.join(dir, 'learnvault.sqlite');
  const configPath = path.join(dir, 'library.json');
  createMinimalSchema(dbPath, 10);

  const seeded = seedState({ dbPath, configPath, coursePath: courseDir });

  const db = new DatabaseSync(dbPath);
  db.prepare('DELETE FROM study_note').run();
  db.close();
  assert.throws(
    () => verifyState({ dbPath, configPath, coursePath: courseDir, lessonSha256: seeded.lessonSha256, minSchemaVersion: 10 }),
    /Study note was not preserved/,
  );

  // Restore note and modify course directory.
  seedState({ dbPath, configPath, coursePath: courseDir });
  writeFileSync(path.join(courseDir, 'extra.txt'), 'unexpected');
  assert.throws(
    () => verifyState({ dbPath, configPath, coursePath: courseDir, lessonSha256: seeded.lessonSha256, minSchemaVersion: 10 }),
    /Synthetic course folder was modified/,
  );
});

test('desktop-smoke workflow runs on releases and desktop paths, not every PR', () => {
  const wf = read('.github/workflows/desktop-smoke.yml');
  assert.match(wf, /workflow_call:/);
  assert.match(wf, /paths:\n\s+- 'crates\/desktop\/\*\*'/);
  assert.match(wf, /smoke-desktop-linux\.sh/);
  assert.match(wf, /smoke-desktop-windows\.ps1/);

  const release = read('.github/workflows/release.yml');
  assert.match(release, /desktop-smoke:\n\s+needs: \[validate-tag, windows, flatpak\]/);
  assert.match(release, /container-approval:[\s\S]*?needs: \[validate-tag, linux, linux-arm64, windows, flatpak, desktop-smoke\]/);
  assert.match(release, /publish:[\s\S]*?needs: \[validate-tag, linux, linux-arm64, windows, flatpak, desktop-smoke, container\]/);
});
