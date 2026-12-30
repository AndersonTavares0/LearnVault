// Helper for desktop install/upgrade smoke tests: computes the core's UUID v5 course ID,
// seeds a synthetic course plus study progress and a note into an existing app database,
// and verifies they survive an in-place upgrade without modifying the synthetic course folder.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const LOCAL_OWNER_ID = 'desktop-local';
const CONFIG_VERSION = 2;
// uuid::Uuid::NAMESPACE_URL (6ba7b811-9dad-11d1-80b4-00c04fd430c8)
const NAMESPACE_URL = Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex');

const REQUIRED_TABLES = ['library', 'media', 'scan', 'study_state', 'study_note'];

export function courseIdFromPath(coursePath) {
  const hash = createHash('sha1').update(NAMESPACE_URL).update(Buffer.from(coursePath, 'utf8')).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  const uuid = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
  return `course-${uuid}`;
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function listCourseFiles(coursePath) {
  return readdirSync(coursePath, { withFileTypes: true })
    .map((entry) => entry.name)
    .sort();
}

function ensureTables(db) {
  const existing = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name),
  );
  const missing = REQUIRED_TABLES.filter((name) => !existing.has(name));
  if (missing.length > 0) {
    throw new Error(`Database is missing required tables: ${missing.join(', ')}`);
  }
}

export function readSchemaVersion(dbPath) {
  if (!existsSync(dbPath)) {
    throw new Error(`Database file does not exist: ${dbPath}`);
  }
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    ensureTables(db);
    const row = db.prepare('PRAGMA user_version').get();
    return Number(row?.user_version ?? 0);
  } finally {
    db.close();
  }
}

export function seedState({
  dbPath,
  configPath,
  coursePath,
  lessonRel = '01-intro.mp4',
  positionSeconds = 123,
  noteContent = 'Smoke test note kept across desktop upgrade',
}) {
  if (!existsSync(dbPath)) {
    throw new Error(`Database file does not exist before seeding (app did not initialize it): ${dbPath}`);
  }
  const lessonFullPath = path.join(coursePath, lessonRel);
  if (!existsSync(lessonFullPath)) {
    throw new Error(`Synthetic lesson file does not exist: ${lessonFullPath}`);
  }
  const stat = statSync(lessonFullPath);
  const now = Math.floor(Date.now() / 1000);
  const courseId = courseIdFromPath(coursePath);
  const mediaId = `media-smoke-${createHash('sha256').update(`${courseId}:${lessonRel}`).digest('hex').slice(0, 16)}`;
  const noteId = `note-smoke-${createHash('sha256').update(`${mediaId}:${noteContent}`).digest('hex').slice(0, 16)}`;

  mkdirSync(path.dirname(configPath), { recursive: true });
  const libraryConfig = {
    version: CONFIG_VERSION,
    courses: [{ id: courseId, path: coursePath }],
  };
  writeFileSync(configPath, JSON.stringify(libraryConfig, null, 2), 'utf8');

  const db = new DatabaseSync(dbPath, { open: true });
  try {
    ensureTables(db);
    db.prepare('INSERT OR REPLACE INTO library (library_id, available) VALUES (?, 1)').run(courseId);
    db.prepare(
      `INSERT OR REPLACE INTO media
        (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
       VALUES (?, ?, ?, ?, ?, ?, 'available')`,
    ).run(mediaId, courseId, lessonRel, lessonRel.toLowerCase(), stat.size, Math.floor(stat.mtimeMs / 1000));
    db.prepare('INSERT INTO scan (library_id, status, completed_at) VALUES (?, ?, ?)').run(
      courseId,
      'completed',
      now,
    );
    db.prepare(
      `INSERT OR REPLACE INTO study_state
        (owner_id, media_id, position_seconds, completed, updated_at)
       VALUES (?, ?, ?, 1, ?)`,
    ).run(LOCAL_OWNER_ID, mediaId, positionSeconds, now);
    db.prepare(
      `INSERT OR REPLACE INTO study_note
        (note_id, owner_id, media_id, position_seconds, content, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(noteId, LOCAL_OWNER_ID, mediaId, positionSeconds, noteContent, now, now);
  } finally {
    db.close();
  }

  return {
    courseId,
    mediaId,
    noteId,
    lessonSha256: sha256File(lessonFullPath),
    schemaVersion: readSchemaVersion(dbPath),
  };
}

export function verifyState({
  dbPath,
  configPath,
  coursePath,
  lessonRel = '01-intro.mp4',
  lessonSha256,
  positionSeconds = 123,
  noteContent = 'Smoke test note kept across desktop upgrade',
  minSchemaVersion = 1,
}) {
  if (!existsSync(configPath)) {
    throw new Error(`Course configuration file is missing after upgrade: ${configPath}`);
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const expectedCourseId = courseIdFromPath(coursePath);
  if (config.version !== CONFIG_VERSION) {
    throw new Error(`Unexpected library.json version after upgrade: ${config.version}`);
  }
  if (!Array.isArray(config.courses) || !config.courses.some((c) => c.id === expectedCourseId && c.path === coursePath)) {
    throw new Error(`Synthetic course ${expectedCourseId} missing from library.json after upgrade`);
  }

  const lessonFullPath = path.join(coursePath, lessonRel);
  const files = listCourseFiles(coursePath);
  if (files.length !== 1 || files[0] !== lessonRel) {
    throw new Error(`Synthetic course folder was modified (expected [${lessonRel}], found [${files.join(', ')}])`);
  }
  if (lessonSha256 && sha256File(lessonFullPath) !== lessonSha256) {
    throw new Error('Synthetic lesson file contents changed during desktop smoke test');
  }

  if (!existsSync(dbPath)) {
    throw new Error(`Database file is missing after upgrade: ${dbPath}`);
  }
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  let schemaVersion = 0;
  try {
    ensureTables(db);
    const integrity = db.prepare('PRAGMA integrity_check').get();
    if (integrity?.integrity_check !== 'ok') {
      throw new Error(`SQLite integrity_check failed: ${integrity?.integrity_check}`);
    }
    schemaVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (schemaVersion < minSchemaVersion) {
      throw new Error(`Database schema regressed (expected >= ${minSchemaVersion}, got ${schemaVersion})`);
    }

    const library = db.prepare('SELECT available FROM library WHERE library_id = ?').get(expectedCourseId);
    if (!library || library.available !== 1) {
      throw new Error(`Synthetic course ${expectedCourseId} missing or unavailable in library table`);
    }

    const media = db
      .prepare('SELECT media_id, availability FROM media WHERE library_id = ? AND relative_path = ?')
      .get(expectedCourseId, lessonRel);
    if (!media || media.availability !== 'available') {
      throw new Error(`Synthetic lesson ${lessonRel} missing or unavailable in media table`);
    }

    const state = db
      .prepare('SELECT position_seconds, completed FROM study_state WHERE owner_id = ? AND media_id = ?')
      .get(LOCAL_OWNER_ID, media.media_id);
    if (!state || Number(state.position_seconds) !== Number(positionSeconds) || Number(state.completed) !== 1) {
      throw new Error(`Study progress was not preserved after upgrade: ${JSON.stringify(state)}`);
    }

    const note = db
      .prepare('SELECT position_seconds, content FROM study_note WHERE owner_id = ? AND media_id = ? AND content = ?')
      .get(LOCAL_OWNER_ID, media.media_id, noteContent);
    if (!note || Number(note.position_seconds) !== Number(positionSeconds)) {
      throw new Error(`Study note was not preserved after upgrade: ${JSON.stringify(note)}`);
    }
  } finally {
    db.close();
  }

  let backupCreated = false;
  if (schemaVersion > minSchemaVersion) {
    const dbName = path.basename(dbPath);
    const siblings = readdirSync(path.dirname(dbPath));
    backupCreated = siblings.some((name) => name.startsWith(`${dbName}.backup-${minSchemaVersion}-`));
    if (!backupCreated) {
      throw new Error(
        `Schema upgraded from ${minSchemaVersion} to ${schemaVersion} without creating a pre-migration backup`,
      );
    }
  }

  return { courseId: expectedCourseId, schemaVersion, backupCreated };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for flag --${key}`);
    }
    args[key] = value;
    i += 1;
  }
  return args;
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);

  switch (command) {
    case 'schema-version': {
      console.log(readSchemaVersion(args.db));
      return;
    }
    case 'seed': {
      const result = seedState({
        dbPath: args.db,
        configPath: args.config,
        coursePath: args['course-path'],
        lessonRel: args['lesson-rel'],
        positionSeconds: args.position !== undefined ? Number(args.position) : undefined,
        noteContent: args.note,
      });
      console.log(JSON.stringify(result));
      return;
    }
    case 'verify': {
      const result = verifyState({
        dbPath: args.db,
        configPath: args.config,
        coursePath: args['course-path'],
        lessonRel: args['lesson-rel'],
        lessonSha256: args['lesson-sha256'],
        positionSeconds: args.position !== undefined ? Number(args.position) : undefined,
        noteContent: args.note,
        minSchemaVersion: args['min-schema'] !== undefined ? Number(args['min-schema']) : undefined,
      });
      console.log(JSON.stringify(result));
      return;
    }
    default:
      throw new Error(`Unknown command: ${command ?? '(none)'}. Expected schema-version, seed, or verify.`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
