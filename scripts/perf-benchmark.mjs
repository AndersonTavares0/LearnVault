#!/usr/bin/env node

// Opt-in local server benchmark. It creates only synthetic data under ~/.cache and never
// opens or changes a user's configured course library.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile, chmod } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const COURSE_COUNT = 300;
const LESSONS_PER_COURSE = 10;
const MEDIA_BYTES = 8 * 1024 * 1024;
const HZ = 100; // Linux /proc/<pid>/stat CPU times are clock ticks; 100 Hz is the common Linux value.

export function parseProcStat(raw) {
	const close = raw.lastIndexOf(')');
	if (close < 0) throw new Error('invalid /proc stat');
	const fields = raw.slice(close + 2).trim().split(/\s+/); // starts at field 3 (state)
	return { cpuTicks: Number(fields[11]) + Number(fields[12]), rssPages: Number(fields[21]) };
}

export function parseProcIo(raw) {
	return Object.fromEntries(raw.trim().split('\n').map((line) => {
		const [key, value] = line.split(':');
		return [key, Number(value.trim())];
	}));
}

function procSnapshot(pid) {
	const stat = parseProcStat(readFileSync(`/proc/${pid}/stat`, 'utf8'));
	const io = parseProcIo(readFileSync(`/proc/${pid}/io`, 'utf8'));
	const status = readFileSync(`/proc/${pid}/status`, 'utf8');
	const rssKb = Number(status.match(/^VmRSS:\s+(\d+)\s+kB$/m)?.[1] ?? 0);
	return { cpuTicks: stat.cpuTicks, rssKb, readCalls: io.syscr, writeCalls: io.syscw, readBytes: io.rchar, writeBytes: io.wchar, diskReadBytes: io.read_bytes, diskWriteBytes: io.write_bytes };
}

function delta(before, after) {
	return Object.fromEntries(Object.keys(before).filter((key) => key !== 'rssKb').map((key) => [key, after[key] - before[key]]));
}

async function timedRequest(url, options, expected = [200]) {
	const start = performance.now();
	const response = await fetch(url, options);
	const elapsedMs = performance.now() - start;
	if (!expected.includes(response.status)) {
		const body = (await response.text()).slice(0, 300);
		throw new Error(`${options?.method ?? 'GET'} ${new URL(url).pathname} returned ${response.status}: ${body}`);
	}
	return { response, elapsedMs };
}

function percentile(values, fraction) {
	const sorted = [...values].sort((a, b) => a - b);
	const position = (sorted.length - 1) * fraction;
	const lower = Math.floor(position);
	const upper = Math.ceil(position);
	return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function usage() {
	console.log('Usage: node scripts/perf-benchmark.mjs --server /path/to/learnvault-server [--idle-seconds 30] [--samples 5]');
}

function assertDiskBacked(directory) {
	if (process.platform !== 'linux') throw new Error('this benchmark requires Linux /proc metrics');
	const unescapeMount = (value) => value.replace(/\\(040|011|012|134)/g, (_, code) => ({ '040': ' ', '011': '\t', '012': '\n', '134': '\\' })[code]);
	const mounts = readFileSync('/proc/mounts', 'utf8').trim().split('\n').map((line) => {
		const [device, mount, type] = line.split(' ');
		return { device, mount: unescapeMount(mount), type };
	});
	const mount = mounts.filter(({ mount }) => directory === mount || directory.startsWith(`${mount.replace(/\/$/, '')}/`)).sort((a, b) => b.mount.length - a.mount.length)[0];
	if (!mount || ['tmpfs', 'ramfs'].includes(mount.type)) throw new Error(`benchmark cache is not on a persistent disk (${mount?.type ?? 'unknown'} at ${mount?.mount ?? directory})`);
}

function parseArgs(argv) {
	const args = { server: null, idleSeconds: 30, samples: 5 };
	for (let i = 0; i < argv.length; i += 1) {
		if (argv[i] === '--help' || argv[i] === '-h') return null;
		if (argv[i] === '--server') args.server = argv[++i];
		else if (argv[i] === '--idle-seconds') args.idleSeconds = Number(argv[++i]);
		else if (argv[i] === '--samples') args.samples = Number(argv[++i]);
		else throw new Error(`unknown argument: ${argv[i]}`);
	}
	if (!args.server) throw new Error('--server is required');
	if (!Number.isInteger(args.idleSeconds) || args.idleSeconds < 1 || args.idleSeconds > 3600) throw new Error('--idle-seconds must be 1..3600');
	if (!Number.isInteger(args.samples) || args.samples < 1 || args.samples > 100) throw new Error('--samples must be 1..100');
	return args;
}

async function freePort() {
	const server = await import('node:net').then(({ createServer }) => createServer());
	await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
	const { port } = server.address();
	await new Promise((resolve) => server.close(resolve));
	return port;
}

async function makeSyntheticLibrary(root) {
	await mkdir(root, { recursive: true });
	for (let i = 0; i < COURSE_COUNT; i += 1) {
		const course = path.join(root, `Course ${String(i).padStart(3, '0')}`);
		await mkdir(course);
		if (i === 0) {
			const media = Buffer.alloc(MEDIA_BYTES);
			for (let offset = 0; offset < media.length; offset += 64 * 1024) media.write(`synthetic benchmark block ${offset / 65536}\n`, offset, 'utf8');
			await writeFile(path.join(course, 'lesson.mp4'), media);
		}
		for (let lesson = 1; lesson <= LESSONS_PER_COURSE; lesson += 1) await writeFile(path.join(course, `Lesson ${lesson}.md`), `# Course ${i}, lesson ${lesson}\n`);
	}
}

async function waitReady(baseUrl, child, timeoutMs = 120_000) {
	const start = performance.now();
	while (performance.now() - start < timeoutMs) {
		if (child.exitCode !== null) throw new Error(`server exited before readiness (code ${child.exitCode})`);
		try {
			const response = await fetch(`${baseUrl}/api/healthz`);
			if (response.ok) return performance.now() - start;
		} catch { /* listener not bound yet */ }
		await delay(100);
	}
	throw new Error(`server did not become ready within ${timeoutMs / 1000}s`);
}

async function authenticated(baseUrl) {
	const response = await fetch(`${baseUrl}/api/login`, {
		method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl },
		body: JSON.stringify({ username: 'perfbench', password: 'synthetic-perf-password-2026' })
	});
	if (!response.ok) throw new Error(`synthetic admin login failed (${response.status})`);
	const cookie = response.headers.get('set-cookie')?.split(';', 1)[0];
	if (!cookie) throw new Error('login response did not set a session cookie');
	return { cookie, origin: baseUrl };
}

async function waitForIndexing(baseUrl, headers) {
	const start = performance.now();
	while (performance.now() - start < 180_000) {
		const response = await fetch(`${baseUrl}/api/indexing`, { headers });
		if (!response.ok) throw new Error(`indexing status returned ${response.status}`);
		const state = await response.json();
		if (state.status === 'done') return state;
		if (state.status === 'error') throw new Error(`initial indexing failed: ${state.last_error ?? 'unknown'}`);
		await delay(250);
	}
	throw new Error('initial indexing did not finish in 180 seconds');
}

async function runBenchmark({ server, idleSeconds, samples }) {
	if (!existsSync(server)) throw new Error(`server binary not found: ${server}`);
	const cache = path.join(os.homedir(), '.cache', 'learnvault-perf');
	await mkdir(cache, { recursive: true, mode: 0o700 });
	assertDiskBacked(cache);
	const work = await mkdtemp(path.join(cache, 'run-'));
	await chmod(work, 0o700);
	let child;
	try {
		const library = path.join(work, 'library');
		const data = path.join(work, 'data');
		await makeSyntheticLibrary(library);
		await mkdir(data, { mode: 0o700 });
		const port = await freePort();
		const baseUrl = `http://127.0.0.1:${port}`;
		const startedAt = performance.now();
		const childEnv = {
			PATH: process.env.PATH ?? '', HOME: os.homedir(), DATA_DIR: data, LIBRARY_DIR: library,
			ADMIN_USERNAME: 'perfbench', ADMIN_PASSWORD: 'synthetic-perf-password-2026',
			LEARNVAULT_UPDATE_CHECK: 'off', LEARNVAULT_AUTO_BACKUP: 'off'
		};
		child = spawn(server, ['--listen-addr', `127.0.0.1:${port}`, '--insecure-http', '--no-update-check'], { env: childEnv, stdio: 'ignore' });
		const startupMs = await waitReady(baseUrl, child);
		const launchToReadyMs = performance.now() - startedAt;
		const processId = child.pid;
		const headers = await authenticated(baseUrl);
		await waitForIndexing(baseUrl, headers);

		const catalogLatencies = [];
		let catalogBytes = 0;
		let courseId;
		for (let i = 0; i < samples; i += 1) {
			const { response, elapsedMs } = await timedRequest(`${baseUrl}/api/catalog`, { headers });
			const body = await response.json();
			catalogBytes = Buffer.byteLength(JSON.stringify(body));
			courseId ??= body.nodes?.find((node) => node.title === 'Course 000')?.course_id;
			catalogLatencies.push(elapsedMs);
		}
		if (!courseId) throw new Error('synthetic media course missing from catalog');

		const searchLatencies = [];
		for (let i = 0; i < samples; i += 1) {
			const { response, elapsedMs } = await timedRequest(`${baseUrl}/api/search?q=${encodeURIComponent('Course 299')}&limit=5`, { headers });
			await response.arrayBuffer();
			searchLatencies.push(elapsedMs);
		}

		const rescanBefore = procSnapshot(processId);
		const rescanStart = performance.now();
		const { response: queued } = await timedRequest(`${baseUrl}/api/admin/catalog/rescan`, { method: 'POST', headers: { ...headers, prefer: 'respond-async' } }, [202]);
		const { id } = await queued.json();
		let rescan;
		for (let i = 0; i < 1800; i += 1) {
			const status = await fetch(`${baseUrl}/api/admin/catalog/rescan/${id}`, { headers });
			if (!status.ok) throw new Error(`rescan status returned ${status.status}`);
			rescan = await status.json();
			if (rescan.complete) break;
			await delay(100);
		}
		if (!rescan?.complete || !rescan.result) throw new Error('unchanged full rescan did not complete');
		const rescanMs = performance.now() - rescanStart;
		const rescanIo = delta(rescanBefore, procSnapshot(processId));

		await delay(250);
		const idleBefore = procSnapshot(processId);
		await delay(idleSeconds * 1000);
		const idleAfter = procSnapshot(processId);
		const idleIo = delta(idleBefore, idleAfter);

		const streamBefore = procSnapshot(processId);
		const streamStart = performance.now();
		const stream = await fetch(`${baseUrl}/api/media?course=${encodeURIComponent(courseId)}&path=lesson.mp4`, {
			headers: { ...headers, range: `bytes=0-${MEDIA_BYTES - 1}` }
		});
		if (stream.status !== 206) throw new Error(`Range stream returned ${stream.status}, expected 206`);
		const streamBody = await stream.arrayBuffer();
		const streamMs = performance.now() - streamStart;
		const streamIo = delta(streamBefore, procSnapshot(processId));

		return {
			benchmark: 'learnvault-server-local-synthetic-v1',
			server: path.resolve(server),
			workload: { courses: COURSE_COUNT, files: COURSE_COUNT * LESSONS_PER_COURSE + 1, streamRangeBytes: MEDIA_BYTES, idleSeconds, latencySamples: samples },
			startup: { readyMs: startupMs, launchToReadyMs },
			catalog: { p50Ms: percentile(catalogLatencies, 0.5), p95Ms: percentile(catalogLatencies, 0.95), responseBytes: catalogBytes },
			search: { p50Ms: percentile(searchLatencies, 0.5), p95Ms: percentile(searchLatencies, 0.95), query: 'Course 299' },
			unchangedRescan: { elapsedMs: rescanMs, courses: rescan.result.courses, io: rescanIo },
			idle: { seconds: idleSeconds, cpuSeconds: idleIo.cpuTicks / HZ, cpuTicks: idleIo.cpuTicks, clockTicksPerSecond: HZ, rssStartKb: idleBefore.rssKb, rssEndKb: idleAfter.rssKb, io: idleIo },
			rangeStream: { status: stream.status, bytes: streamBody.byteLength, elapsedMs: streamMs, mibPerSecond: streamBody.byteLength / (1024 * 1024) / (streamMs / 1000), cpuSeconds: streamIo.cpuTicks / HZ, cpuTicks: streamIo.cpuTicks, readCalls: streamIo.readCalls, readBytes: streamIo.readBytes, diskReadBytes: streamIo.diskReadBytes }
		};
	} finally {
		if (child && child.exitCode === null) {
			child.kill('SIGTERM');
			await Promise.race([new Promise((resolve) => child.once('exit', resolve)), delay(5000)]);
			if (child.exitCode === null) child.kill('SIGKILL');
		}
		await rm(work, { recursive: true, force: true });
	}
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
	try {
		const args = parseArgs(process.argv.slice(2));
		if (!args) usage();
		else console.log(JSON.stringify(await runBenchmark({ ...args, server: path.resolve(args.server) }), null, 2));
	} catch (error) {
		console.error(`perf-benchmark: ${error.message}`);
		process.exitCode = 1;
	}
}
