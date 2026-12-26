import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, statSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { availableParallelism, tmpdir } from 'node:os';
import { execFile } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const daemon = readFileSync(join(root, 'deploy/scripts/updater-daemon.sh'), 'utf8');
const functions = daemon.slice(daemon.indexOf('# Return minutes'), daemon.indexOf('if [ "$AUTO_UPDATE"'));

// Every test has its own directory and child processes, so they are collected here and run in parallel at the end.
const cases = [];
const test = (name, body) => cases.push([name, body]);

// The timeout only stops a hang: Git for Windows needs seconds for the processes Linux starts in milliseconds.
const run = (command, args, { input, ...options } = {}) => new Promise(done => {
    const child = execFile(command, args, { timeout: 60_000, ...options }, (error, stdout, stderr) => done({ status: error ? error.code : 0, stdout, stderr }));
    child.stdin.on('error', () => {}); // the script may exit without reading its input
    child.stdin.end(input);
});
// The scripts only know POSIX paths; with C:\x they would create a relative "C:" folder.
const posix = path => process.platform === 'win32' ? path.replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`).replaceAll('\\', '/') : path;

for (const [window, clock, status] of [
    ['03:15-05:30', '03:14', 1], ['03:15-05:30', '03:15', 0],
    ['03:15-05:30', '05:29', 0], ['03:15-05:30', '05:30', 1],
    ['23:30-01:15', '23:29', 1], ['23:30-01:15', '23:30', 0],
    ['23:30-01:15', '00:45', 0], ['23:30-01:15', '01:15', 1],
    ['09:00-10:00', '09:08', 0], ['24:00-05:00', '03:00', 2],
    ['03:60-05:00', '03:00', 2], ['03:00-03:00', '03:00', 2],
    ['3:00-05:00', '03:00', 2], ['bad', '03:00', 2],
]) {
    test(`maintenance window ${window} at ${clock} returns ${status}`, async () => {
        const result = await run('sh', ['-c', `${functions}\nin_window "$1" "$2"`, 'test', window, clock]);
        assert.equal(result.status, status, result.stderr);
    });
}

function fixture(t, settings = {}) {
    const directory = mkdtempSync(join(tmpdir(), 'learnvault-updater-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const bin = join(directory, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'docker'), `#!/bin/sh
printf '%s|%s\\n' "\${LEARNVAULT_IMAGE:-}" "$*" >> "$TEST_LOG"
case "$1" in compose) printf '%s|%s|%s|%s\\n' "$COMPOSE_PROJECT_NAME" "$COMPOSE_FILE" "$COMPOSE_PATH_SEPARATOR" "$*" >> "$TEST_COMPOSE_LOG";; esac
case "$*" in
  'compose exec -T learnvault wget'*|'compose exec -T learnvault sh -c '*)
    shift 4
    PORT="$TEST_CONTAINER_PORT" exec "$@" ;;
  'compose exec -T learnvault /app/learnvault-server backup'*) exit "$TEST_BACKUP_EXIT" ;;
  'pull '*) exit "$TEST_PULL_EXIT" ;;
  'tag '*) exit "$TEST_TAG_EXIT" ;;
  'inspect --format={{.Image}} learnvault') printf 'sha256:previous' ;;
  'inspect --format={{.Config.Image}} learnvault') printf 'sha256:running' ;;
  *'.Destination "/data"'*) printf '%s' "$TEST_DATA_MOUNT" ;;
  *com.docker.compose.project.config_files*) printf '%s' "$TEST_COMPOSE_FILES" ;;
  *com.docker.compose.project.working_dir*) printf '%s' "$HOME" ;;
  *com.docker.compose.project*) printf 'study-live' ;;
  *com.docker.compose.config-hash*) printf 'running-hash' ;;
  'compose config --hash learnvault') printf 'learnvault %s\\n' "$TEST_COMPOSE_HASH" ;;
  'compose config --images learnvault') printf '%s\\n' "\${TEST_PINNED_IMAGE:-\${LEARNVAULT_IMAGE:-$TEST_PROJECT_IMAGE}}" ;;
  'inspect --format='*) printf 'healthy' ;;
  'compose up -d --no-build '*) exit "$TEST_START_EXIT" ;;
esac
`, { mode: 0o700 });
    writeFileSync(join(bin, 'wget'), `#!/bin/sh
[ "$4" = "http://127.0.0.1:$TEST_CONTAINER_PORT/api/healthz" ] || exit 1
if [ ! -f "$TEST_COUNTER" ]; then
  touch "$TEST_COUNTER"
  printf '{"version":"%s"}' "$TEST_INSTALLED_VERSION"
else
  printf '{"version":"%s"}' "$TEST_ACTIVE_VERSION"
fi
`, { mode: 0o700 });
    writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 99\n', { mode: 0o700 });
    // A stand-in for cosign: it records how it was called and exits with TEST_COSIGN_EXIT.
    const cosignLog = join(directory, 'cosign.log');
    writeFileSync(cosignLog, '');
    if (!settings.NO_COSIGN) writeFileSync(join(bin, 'cosign'), '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$TEST_COSIGN_LOG"\nif [ "${TEST_COSIGN_EXIT:-0}" != 0 ]; then echo "no matching signatures" >&2; exit "$TEST_COSIGN_EXIT"; fi\nprintf \'[{"critical":{"image":{"docker-manifest-digest":"sha256:%s"}}}]\' "${TEST_COSIGN_DIGEST}"\n', { mode: 0o700 });
    const log = join(directory, 'docker.log');
    writeFileSync(log, '');
    const composeLog = join(directory, 'compose.log');
    writeFileSync(composeLog, '');
    const home = posix(directory);
    const env = {
        PATH: `${bin}${delimiter}${process.env.PATH}`, HOME: home,
        DATA_DIR: home, TEST_LOG: posix(log), TEST_COUNTER: `${home}/counter`,
        TEST_COSIGN_LOG: posix(cosignLog), TEST_COSIGN_EXIT: '0', TEST_COSIGN_DIGEST: 'a'.repeat(64),
        TEST_COMPOSE_LOG: posix(composeLog), TEST_COMPOSE_FILES: `${home}/compose.yaml`,
        TEST_COMPOSE_HASH: 'running-hash', TEST_TAG_EXIT: '0',
        TEST_PROJECT_IMAGE: 'ghcr.io/andersontavares0/learnvault:latest',
        TEST_CONTAINER_PORT: '8090', TEST_INSTALLED_VERSION: 'v1.0.0', TEST_DATA_MOUNT: home,
        TEST_ACTIVE_VERSION: 'v1.0.1', TEST_START_EXIT: '0', TEST_PULL_EXIT: '0', TEST_BACKUP_EXIT: '0',
        ...settings,
    };
    return { env, log, directory, cosignLog, composeLog };
}

test('update reads both versions through the port configured in the service', async t => {
    const f = fixture(t, { PORT: '8090', TEST_CONTAINER_PORT: '18096' });
    const result = await run('sh', [join(root, 'deploy/scripts/update.sh'), '1.0.1'], { env: f.env });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /Installed version: v1\.0\.0/);
    assert.match(result.stdout, /updated to version 1\.0\.1 and validated/);
});

test('an unreadable installed version leaves the service and database untouched', async t => {
    const f = fixture(t, { TEST_INSTALLED_VERSION: '' });
    const result = await run('sh', [join(root, 'deploy/scripts/update.sh'), '1.0.1'], { env: f.env });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.doesNotMatch(readFileSync(f.log, 'utf8'), /backup|pull |compose up|compose stop/);
});

test('a standalone update records readable history in the running service data mount', async t => {
    const f = fixture(t);
    delete f.env.DATA_DIR;
    const history = join(f.directory, 'update-history.json');
    for (let attempt = 0; attempt < 2; attempt++) {
        rmSync(join(f.directory, 'counter'), { force: true });
        const result = await run('sh', ['-c', 'umask 077; exec sh "$@"', 'sh', join(root, 'deploy/scripts/update.sh'), '1.0.1'], { env: f.env });
        assert.equal(result.status, 0, result.stdout + result.stderr);
    }
    assert.deepEqual(JSON.parse(readFileSync(history, 'utf8')).map(entry => entry.status), ['success', 'success']);
    if (process.platform !== 'win32') assert.equal(statSync(history).mode & 0o777, 0o644); // Windows has no permission bits
});

for (const settings of [
    { AUTO_UPDATE_WINDOW: '25:00-01:00' },
    { AUTO_UPDATE_WINDOW: '03:00-03:00' },
    { CHECK_INTERVAL_SECONDS: '0' },
    { CHECK_INTERVAL_SECONDS: '-1' },
    { CHECK_INTERVAL_SECONDS: '1.5' },
    { CHECK_INTERVAL_SECONDS: '000' },
    { CHECK_INTERVAL_SECONDS: '2147483648' },
    { CHECK_INTERVAL_SECONDS: '10000000000' },
]) {
    test(`invalid daemon configuration fails before Docker: ${JSON.stringify(settings)}`, async t => {
        const fixtureData = fixture(t, { AUTO_UPDATE: 'true', ...settings });
        const result = await run('sh', [join(root, 'deploy/scripts/updater-daemon.sh')], { env: fixtureData.env });
        assert.equal(result.status, 1);
        assert.equal(readFileSync(fixtureData.log, 'utf8'), '');
    });
}

test('automatic updates remain opt-in even when settings are invalid', async t => {
    const fixtureData = fixture(t, { AUTO_UPDATE: 'false', CHECK_INTERVAL_SECONDS: '0' });
    const result = await run('sh', [join(root, 'deploy/scripts/updater-daemon.sh')], { env: fixtureData.env });
    assert.equal(result.status, 99);
    assert.equal(readFileSync(fixtureData.log, 'utf8'), '');
});

for (const [name, settings, expectedStatus, rollback] of [
    ['matching target', {}, 0, false],
    ['wrong healthy version', { TEST_ACTIVE_VERSION: '1.0.0' }, 1, true],
    ['missing healthy version', { TEST_ACTIVE_VERSION: '' }, 1, true],
    ['startup failure', { TEST_START_EXIT: '1' }, 1, true],
    ['download failure', { TEST_PULL_EXIT: '1' }, 1, false],
    ['backup failure', { TEST_BACKUP_EXIT: '1' }, 1, false],
    ['unsigned image', { TEST_COSIGN_EXIT: '1' }, 1, false],
    ['missing cosign', { NO_COSIGN: '1' }, 1, false],
    ['unknown verification setting', { LEARNVAULT_VERIFY_SIGNATURE: 'True' }, 1, false],
    ['malformed signer repository', { LEARNVAULT_GITHUB_REPO: 'a(b)|c' }, 1, false],
    ['hostile image repository', { LEARNVAULT_IMAGE_REPO: 'ghcr.io/x;touch /tmp/pwn' }, 1, false],
    ['image repository that looks like an option', { LEARNVAULT_IMAGE_REPO: '--all-tags' }, 1, false],
]) {
    test(`update ${name}`, async t => {
        const fixtureData = fixture(t, settings);
        const result = await run('sh', [join(root, 'deploy/scripts/update.sh'), '1.0.1'], { env: fixtureData.env });
        assert.equal(result.status, expectedStatus, result.stderr);
        const calls = readFileSync(fixtureData.log, 'utf8');
        if (rollback) {
            assert.match(calls, /sha256:previous\|compose run --rm --entrypoint \/app\/learnvault-server learnvault restore --backup/);
            assert.match(calls, /sha256:previous\|compose up -d learnvault/);
        } else {
            assert.doesNotMatch(calls, /compose run/);
        }
        if (settings.TEST_PULL_EXIT || settings.TEST_BACKUP_EXIT) assert.doesNotMatch(calls, /compose up/);
        // A target that cannot be verified is refused before any backup, download or change.
        if (settings.TEST_COSIGN_EXIT || settings.NO_COSIGN || settings.LEARNVAULT_VERIFY_SIGNATURE || settings.LEARNVAULT_GITHUB_REPO || settings.LEARNVAULT_IMAGE_REPO) assert.doesNotMatch(calls, /backup|pull |compose up/);
        if (settings.LEARNVAULT_VERIFY_SIGNATURE || settings.LEARNVAULT_GITHUB_REPO || settings.LEARNVAULT_IMAGE_REPO) return; // refused as a bad setting, before any history entry
        const history = JSON.parse(readFileSync(join(fixtureData.directory, 'update-history.json'), 'utf8'));
        assert.equal(history[0].status, expectedStatus === 0 ? 'success' : rollback ? 'rollback' : (settings.TEST_COSIGN_EXIT || settings.NO_COSIGN) ? 'failed_verification' : (settings.LEARNVAULT_VERIFY_SIGNATURE || settings.LEARNVAULT_GITHUB_REPO) ? null : settings.TEST_PULL_EXIT ? 'failed_download' : 'failed_pre_backup');
    });
}

test('update and rollback use the running project and all its Compose overlays in order', async t => {
    const f = fixture(t, { COMPOSE_PROJECT_NAME: 'incorrect', COMPOSE_FILE: 'compose.yaml', TEST_START_EXIT: '1' });
    const overlays = ['compose.yaml', 'compose.secrets.yaml', 'compose.proxy.yaml'].map(file => posix(join(f.directory, file))).join(',');
    const result = await run('sh', [join(root, 'deploy/scripts/update.sh'), '1.0.1'], { env: { ...f.env, TEST_COMPOSE_FILES: overlays } });
    assert.equal(result.status, 1, result.stderr);
    const calls = readFileSync(f.composeLog, 'utf8').trim().split('\n');
    for (const command of ['compose up -d --no-build learnvault', 'compose stop learnvault', 'compose run --rm', 'compose up -d learnvault']) {
        assert.ok(calls.some(call => call.startsWith(`study-live|${overlays}|,|${command}`)), calls.join('\n'));
    }
});

test('relative updater state stays in the invoking directory when Compose runs elsewhere', async t => {
    const f = fixture(t, { DATA_DIR: 'state' });
    const caller = join(f.directory, 'caller');
    mkdirSync(caller);
    const result = await run('sh', [join(root, 'deploy/scripts/update.sh'), '1.0.1'], { cwd: caller, env: f.env });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(readFileSync(join(caller, 'state', 'update-history.json'), 'utf8'))[0].status, 'success');
    assert.throws(() => readFileSync(join(caller, 'state', '.update.lock')), { code: 'ENOENT' });
});

for (const [settings, message] of [
    [{ TEST_COMPOSE_HASH: 'different' }, /Compose settings do not match/],
    [{ TEST_PINNED_IMAGE: 'learnvault-rust:local' }, /Compose does not select the target release image/],
]) {
    test(`refuses to replace the service: ${message.source}`, async t => {
        const f = fixture(t, settings);
        const result = await run('sh', [join(root, 'deploy/scripts/update.sh'), '1.0.1'], { env: f.env });
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stdout, message);
        assert.doesNotMatch(readFileSync(f.log, 'utf8'), /backup|pull |compose up|compose stop/);
    });
}

test('the target image is verified against the release workflow identity', async t => {
    const fixtureData = fixture(t);
    const result = await run('sh', [join(root, 'deploy/scripts/update.sh'), '1.0.1'], { env: fixtureData.env });
    assert.equal(result.status, 0, result.stderr);
    const call = readFileSync(fixtureData.cosignLog, 'utf8');
    assert.match(call, /^verify ghcr\.io\/andersontavares0\/learnvault:1\.0\.1 /);
    assert.match(call, /--certificate-oidc-issuer https:\/\/token\.actions\.githubusercontent\.com/);
    assert.match(call, /--certificate-identity-regexp \^https:\/\/github\\\.com\/AndersonTavares0\/LearnVault\/\\\.github\/workflows\/release\\\.yml@refs\//);
});

test('the image that is pulled and started is the verified digest, not the tag', async t => {
    const fixtureData = fixture(t);
    const result = await run('sh', [join(root, 'deploy/scripts/update.sh'), '1.0.1'], { env: fixtureData.env });
    assert.equal(result.status, 0, result.stderr);
    const calls = readFileSync(fixtureData.log, 'utf8');
    const digest = `ghcr.io/andersontavares0/learnvault@sha256:${'a'.repeat(64)}`;
    assert.match(calls, new RegExp(`pull ${digest}`));
    assert.match(calls, new RegExp(`${digest}\\|compose up -d --no-build`));
    assert.doesNotMatch(calls, /learnvault:1\.0\.1/);
});

// A later `docker compose up -d` must not bring the old image back.
for (const [name, settings, status, tagged, warned] of [
    ['latest follows the update', {}, 0, 'latest', false],
    ['the matching minor line follows the update', { TEST_PROJECT_IMAGE: 'ghcr.io/andersontavares0/learnvault:1.0' }, 0, '1.0', false],
    ['another minor line is not moved', { TEST_PROJECT_IMAGE: 'ghcr.io/andersontavares0/learnvault:0.9' }, 0, null, true],
    ['a pinned version is left alone', { TEST_PROJECT_IMAGE: 'ghcr.io/andersontavares0/learnvault:1.0.0' }, 0, null, true],
    ['a pin on the new version needs nothing', { TEST_PROJECT_IMAGE: 'ghcr.io/andersontavares0/learnvault:1.0.1' }, 0, null, false],
    ['a failed tag is reported', { TEST_TAG_EXIT: '1' }, 0, 'latest', true],
    ['a rollback moves nothing', { TEST_START_EXIT: '1' }, 1, null, false],
]) {
    test(`project image after an update: ${name}`, async t => {
        const f = fixture(t, settings);
        const result = await run('sh', [join(root, 'deploy/scripts/update.sh'), '1.0.1'], { env: f.env });
        assert.equal(result.status, status, result.stdout + result.stderr);
        const tag = readFileSync(f.log, 'utf8').match(/\|tag (.*)/)?.[1] ?? null;
        assert.equal(tag, tagged && `ghcr.io/andersontavares0/learnvault@sha256:${'a'.repeat(64)} ghcr.io/andersontavares0/learnvault:${tagged}`);
        assert.equal(/ACTION NEEDED: .*Set LEARNVAULT_IMAGE=ghcr\.io\/andersontavares0\/learnvault:1\.0\.1 in \.env/.test(result.stdout), warned, result.stdout);
    });
}

test('the signer identity accepts only the release workflow of this repository', async () => {
    const script = readFileSync(join(root, 'deploy/scripts/update.sh'), 'utf8');
    const fn = script.slice(script.indexOf('signer_identity_regex() {'), script.indexOf('log() {'));
    const { stdout: regex } = await run('sh', ['-c', `${fn}\nsigner_identity_regex "$1"`, 'test', 'AndersonTavares0/LearnVault']);
    const matches = async id => (await run('grep', ['-Eq', regex], { input: id })).status === 0;
    const base = 'https://github.com/AndersonTavares0/LearnVault/.github/workflows/release.yml';
    assert.ok(await matches(`${base}@refs/tags/v0.9.0`));
    assert.ok(await matches(`${base}@refs/tags/v0.9.0-rc.5`));
    assert.ok(await matches(`${base}@refs/heads/main`));
    assert.ok(!await matches(`${base}@refs/heads/feature`));
    assert.ok(!await matches(`${base}@refs/tags/v0.9`));
    assert.ok(!await matches(base.replace('release.yml', 'ci.yml') + '@refs/tags/v0.9.0'));
    assert.ok(!await matches(base.replace('AndersonTavares0', 'Evil') + '@refs/tags/v0.9.0'));
    assert.ok(!await matches(base.replace('LearnVault', 'LearnVault2') + '@refs/tags/v0.9.0'));
    assert.ok(!await matches(`x${base}@refs/tags/v0.9.0`));
});

// The channel decides which releases may be installed; the signature check is separate.
for (const [name, settings, target, status, pulled] of [
    ['stable refuses a candidate', {}, '1.0.1-rc.2', 1, false],
    ['rc accepts a candidate', { LEARNVAULT_CHANNEL: 'rc', TEST_ACTIVE_VERSION: 'v1.0.1-rc.2' }, '1.0.1-rc.2', 0, true],
    ['rc still refuses a malformed candidate', { LEARNVAULT_CHANNEL: 'rc' }, '1.0.1-rc.0', 1, false],
    ['an older candidate is skipped', { LEARNVAULT_CHANNEL: 'rc' }, '0.9.0-rc.5', 0, false],
    ['an older release is skipped', {}, '0.9.0', 0, false],
    ['an unknown channel is refused', { LEARNVAULT_CHANNEL: 'nightly' }, '1.0.1', 1, false],
]) {
    test(`update channel: ${name}`, async t => {
        const fixtureData = fixture(t, settings);
        const result = await run('sh', [join(root, 'deploy/scripts/update.sh'), target], { env: fixtureData.env });
        assert.equal(result.status, status, result.stderr);
        const calls = readFileSync(fixtureData.log, 'utf8');
        assert.equal(/pull /.test(calls), pulled, calls);
    });
}

test('signature checking can be turned off for a private mirror', async t => {
    const fixtureData = fixture(t, { LEARNVAULT_VERIFY_SIGNATURE: 'false', TEST_COSIGN_EXIT: '1' });
    const result = await run('sh', [join(root, 'deploy/scripts/update.sh'), '1.0.1'], { env: fixtureData.env });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(fixtureData.cosignLog, 'utf8'), '');
});

test('an existing update lock prevents a second attempt from touching Docker', async t => {
    const fixtureData = fixture(t);
    mkdirSync(join(fixtureData.directory, '.update.lock'));
    const result = await run('sh', [join(root, 'deploy/scripts/update.sh'), '1.0.1'], { env: fixtureData.env });
    assert.equal(result.status, 1);
    assert.equal(readFileSync(fixtureData.log, 'utf8'), '');
});

for (const interval of ['1', '0008', '2147483647']) {
    test(`valid daemon interval ${interval} reaches the polling loop`, async t => {
        const fixtureData = fixture(t, { AUTO_UPDATE: 'true', CHECK_INTERVAL_SECONDS: interval });
        const result = await run('sh', [join(root, 'deploy/scripts/updater-daemon.sh')], { env: fixtureData.env });
        assert.equal(result.status, 99);
        assert.match(readFileSync(fixtureData.log, 'utf8'), /compose version/);
    });
}

describe('updater flow', { concurrency: availableParallelism() }, () => {
    for (const [name, body] of cases) it(name, body);
});
