import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProcIo, parseProcStat } from './perf-benchmark.mjs';

test('parses Linux process counters when command name contains spaces and parentheses', () => {
	const fields = Array.from({ length: 22 }, (_, index) => String(index + 1));
	fields[0] = 'S';
	fields[11] = '101';
	fields[12] = '7';
	fields[21] = '4096';
	assert.deepEqual(parseProcStat(`77 (server with ) parens) ${fields.join(' ')}`), { cpuTicks: 108, rssPages: 4096 });
});

test('parses Linux process I/O counters', () => {
	assert.deepEqual(parseProcIo('rchar: 19\nwchar: 23\nsyscr: 5\nsyscw: 2\nread_bytes: 7\nwrite_bytes: 11\ncancelled_write_bytes: 0\n'), {
		rchar: 19, wchar: 23, syscr: 5, syscw: 2, read_bytes: 7, write_bytes: 11, cancelled_write_bytes: 0
	});
});
