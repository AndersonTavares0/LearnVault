// Contracts that keep a green run honest: nothing retried into a pass, skipped in silence or failing unnoticed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
const alert = read('.github/workflows/main-ci-alert.yml');
const job = (workflow, name) => workflow.split(`\n  ${name}:\n`)[1].split(/\n  [a-z0-9-]+:\n/)[0];

test('a flaky or focused browser test fails CI, with the trace of the failed attempt kept', () => {
	const config = read('playwright.config.ts');
	assert.match(config, /failOnFlakyTests: !!process\.env\.CI/);
	assert.match(config, /forbidOnly: !!process\.env\.CI/);
	assert.match(config, /trace: 'retain-on-failure'/);
});

test('every CI job that runs media tests installs FFmpeg first', () => {
	const ci = read('.github/workflows/ci.yml');
	for (const [name, tests] of [['rust', 'cargo nextest run'], ['e2e-server', 'pnpm exec playwright test']]) {
		const steps = job(ci, name);
		const install = steps.indexOf('./scripts/ci-apt-install.sh ffmpeg');
		assert.ok(install >= 0 && install < steps.indexOf(tests), `${name} must install ffmpeg before its tests`);
	}
});

test('container cache writes stay on main and apt attempts are bounded', () => {
	const ci = read('.github/workflows/ci.yml');
	assert.match(ci, /cache-to: \$\{\{ github\.event_name == 'push' && 'type=gha,scope=rust-oci,mode=max' \|\| '' \}\}/);
	assert.match(ci, /APT_ATTEMPT_SECONDS: '150'/);
	assert.match(read('scripts/ci-apt-install.sh'), /\$\{APT_ATTEMPT_SECONDS:-75\}/);
});

test('release scans use the same pinned Trivy version as CI', () => {
	const trivyVersions = (workflow) => {
		const lines = workflow.split('\n');
		return lines.flatMap((line, index) => {
			if (!line.includes('aquasecurity/trivy-action@')) return [];
			const version = lines.slice(index + 1, index + 12).map((next) => next.match(/^\s+version: (v\S+)$/)?.[1]).find(Boolean);
			return version ? [version] : [];
		});
	};
	const ci = trivyVersions(read('.github/workflows/ci.yml'));
	assert.equal(ci.length, 1, 'CI pins one Trivy version');
	const release = trivyVersions(read('.github/workflows/release.yml'));
	assert.deepEqual(release, [ci[0], ci[0]], 'both release scans use the CI version');
});

test('the failure alert watches every workflow that runs on main', () => {
	const watched = alert.match(/workflows: \[(.+)\]/)[1].split(', ');
	const named = ['ci', 'release-please', 'release', 'flatpak', 'desktop-smoke'].map((file) => read(`.github/workflows/${file}.yml`).match(/^name: (.+)$/m)[1]);
	// CodeQL uses the repository's default setup, so it has no workflow file.
	assert.deepEqual([...watched].sort(), [...named, 'CodeQL'].sort());
	assert.doesNotMatch(alert, /branches:/, 'a release runs on its tag');
	assert.match(alert, /!startsWith\(github\.event\.workflow_run\.event, 'pull_request'\)/);
});

test('each failing workflow gets its own issue', { skip: process.platform === 'win32' }, (t) => {
	const directory = mkdtempSync(path.join(tmpdir(), 'alert-'));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const script = alert.split('        run: |\n')[1].replace(/^ {10}/gm, '');
	const gh = path.join(directory, 'gh');
	writeFileSync(gh, `#!/bin/sh
if [ "$2" = list ]; then echo '[{"number":7,"title":"ci: CI failed on main (aaaaaaa)"}]'; else echo "$*" >> "${directory}/calls"; fi
`);
	chmodSync(gh, 0o755);
	const callsFor = (name) => {
		writeFileSync(path.join(directory, 'calls'), '');
		const result = spawnSync('bash', ['--norc', '-c', script], {
			encoding: 'utf8',
			env: { PATH: `${directory}:${process.env.PATH}`, REPOSITORY: 'o/r', WORKFLOW_NAME: name, RUN_URL: 'u', HEAD_SHA: 'b'.repeat(40), RUN_ID: '1' }
		});
		assert.equal(result.status, 0, result.stderr);
		return readFileSync(path.join(directory, 'calls'), 'utf8');
	};
	assert.match(callsFor('CI'), /^issue comment 7 /m);
	const other = callsFor('Release Please');
	assert.doesNotMatch(other, /issue comment/);
	assert.match(other, /^issue create .*--title ci: Release Please failed on main \(bbbbbbb\)/m);
});
