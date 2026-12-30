import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// A bare `fetch(` call, not a method such as TanStack Query's `query.fetch(` or its definition.
const NETWORK_FETCH = /(?<![\w$.#])fetch\((?![^)]*\)\s*\{)/;

// Cutover (#340): the React build writes the same server/desktop roots the Svelte app used.
const HTTP_ROOT = resolve(process.cwd(), '../../crates/server/web/build');
const DESKTOP_ROOT = resolve(process.cwd(), '../../crates/desktop/frontend-dist');

function readBundles(root: string): string {
	const contents: string[] = [];
	const walk = (directory: string) => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const path = join(directory, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (entry.name.endsWith('.js')) contents.push(readFileSync(path, 'utf8'));
		}
	};
	walk(root);
	return contents.join('\n');
}

function buildOutputsIfNeeded(...scripts: string[]): void {
	if (process.env.LEARNVAULT_PREBUILT_OUTPUTS === '1') return;
	// Vitest sets NODE_ENV=test, which would bundle the development build of React and leave it in the output folders.
	for (const script of scripts) execFileSync('pnpm', ['run', script], { cwd: process.cwd(), stdio: 'pipe', shell: true, env: { ...process.env, NODE_ENV: 'production' } });
}

describe('production shell contract', () => {
	it('emits both shells with immutable assets', () => {
		buildOutputsIfNeeded('build', 'build:desktop');
		for (const dir of [HTTP_ROOT, DESKTOP_ROOT]) {
			const shell = join(dir, '200.html');
			expect(existsSync(shell)).toBe(true);
			expect(readFileSync(shell, 'utf8')).toContain('/_app/immutable/');
		}
	}, 60_000);

	it('ships a desktop bundle with no network fetch and the custom media scheme', () => {
		buildOutputsIfNeeded('build', 'build:desktop');
		const desktop = readBundles(DESKTOP_ROOT);
		const http = readBundles(HTTP_ROOT);

		// The desktop app is offline by contract: no code path may open the network.
		expect(desktop).not.toMatch(NETWORK_FETCH);
		expect(http).toMatch(NETWORK_FETCH);
		expect(desktop).toContain('learnvault-media');
		expect(desktop).not.toContain('/api/media?course=');
		expect(desktop).not.toContain('/transcription');
		expect(desktop).not.toContain('Transcribing');
		expect(desktop).not.toContain('/api/ai');
		expect(desktop).not.toContain('Suggest flashcards');
		expect(http).toContain('/api/media?course=');
		expect(http).not.toContain('learnvault-media');
	}, 60_000);

	it('keeps the screens and the PDF engine out of the opening scripts', () => {
		buildOutputsIfNeeded('build');
		const shell = readFileSync(join(HTTP_ROOT, '200.html'), 'utf8');
		const assets = [...shell.matchAll(/(?:src|href)="\/(_app\/[^"]+)"/g)].map((match) => match[1]);
		// The server answers 503 to a file when four are already being opened, and a page whose stylesheet
		// is refused stays unstyled: the shell asks for the entry and the styles only.
		expect(assets.map((name) => name.split('.').pop()).sort()).toEqual(['css', 'js']);
		const entry = assets.find((name) => name.endsWith('.js'))!;
		const imported = [...readFileSync(join(HTTP_ROOT, entry), 'utf8').matchAll(/(?:from|import)\s*["`']\.\/([^"`']+\.js)["`']/g)].map((match) => `_app/immutable/${match[1]}`);
		expect(imported.length).toBeGreaterThan(0);
		// 960 kB after the four interface completion packages (906 kB when the screens were split, 1,250 kB before). The server sends them uncompressed.
		const opening = new Set([entry, ...imported]);
		expect([...opening].reduce((sum, name) => sum + readFileSync(join(HTTP_ROOT, name)).byteLength, 0)).toBeLessThan(1_000_000);
	}, 60_000);

	it('makes no third-party requests from the shell or styles', () => {
		buildOutputsIfNeeded('build');
		const shell = readFileSync(join(HTTP_ROOT, '200.html'), 'utf8');
		const css = readdirSync(join(HTTP_ROOT, '_app/immutable')).filter((name) => name.endsWith('.css'))
			.map((name) => readFileSync(join(HTTP_ROOT, '_app/immutable', name), 'utf8')).join('\n');
		// License banners mention URLs but load nothing.
		expect((shell + css).replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
	}, 60_000);
});
