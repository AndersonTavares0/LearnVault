import { describe, expect, it } from 'vitest';
import { highlightParts, parseCues, searchCues } from '@/lib/palette';
import { findLessonLocation } from '@/lib/router';
import { normalizeForSearch } from '@/lib/search';
import type { Catalog, CatalogNode } from '@/lib/transport';

function buildVtt(count: number): string {
	const lines = ['WEBVTT', ''];
	for (let i = 0; i < count; i++) {
		const startSec = i * 2;
		const endSec = startSec + 1;
		const fmt = (s: number) => {
			const h = String(Math.floor(s / 3600)).padStart(2, '0');
			const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
			const sec = String(s % 60).padStart(2, '0');
			return `${h}:${m}:${sec}.000`;
		};
		lines.push(`${fmt(startSec)} --> ${fmt(endSec)}`);
		lines.push(i % 25 === 0 ? `Cue ${i} discusses Rust ownership and borrowing rules.` : `Cue ${i} general lecture narration text.`);
		lines.push('');
	}
	return lines.join('\n');
}

function buildCatalog(courses: number, lessonsPerCourse: number): Catalog {
	const nodes: CatalogNode[] = [];
	for (let c = 0; c < courses; c++) {
		const children: CatalogNode[] = [];
		for (let l = 0; l < lessonsPerCourse; l++) {
			children.push({
				title: `Lesson ${l}`,
				path: `course-${c}/lesson-${l}`,
				role: 'lesson',
				files: [{ name: `lesson-${l}.mp4`, path: `course-${c}/lesson-${l}.mp4`, size: 1024, mediaId: `m-${c}-${l}`, kind: 'media', availability: 'available' }],
				looseFiles: [],
				children: []
			});
		}
		nodes.push({
			title: `Course ${c}`,
			path: `course-${c}`,
			role: 'course',
			courseId: `course-${c}`,
			files: [],
			looseFiles: [],
			children
		});
	}
	return { complete: true, looseFiles: [], nodes };
}

describe('algorithmic complexity and scaling bounds', () => {
	it('parses and searches 5,000 VTT cues in bounded linear time', () => {
		const vtt = buildVtt(5_000);
		const t0 = performance.now();
		const cues = parseCues(vtt);
		const hits = searchCues(cues, 'ownership', 20);
		const elapsedMs = performance.now() - t0;

		expect(cues).toHaveLength(5_000);
		expect(hits).toHaveLength(20);
		expect(elapsedMs).toBeLessThan(500);
	});

	it('handles long text and regex metacharacters in highlightParts without backtracking blowup', () => {
		const longText = 'Ownership (a+b)* [c] '.repeat(2_000);
		const t0 = performance.now();
		const parts = highlightParts(longText, '(a+b)*');
		const elapsedMs = performance.now() - t0;

		expect(parts.some((p) => p.marked)).toBe(true);
		expect(elapsedMs).toBeLessThan(200);
	});

	it('normalizes 5,000 accented strings within bounded time', () => {
		const samples = Array.from({ length: 5_000 }, (_, i) => `Introdução à Programação Assíncrona — Aula ${i}`);
		const t0 = performance.now();
		const normalized = samples.map(normalizeForSearch);
		const elapsedMs = performance.now() - t0;

		expect(normalized[0]).toContain('introducao');
		expect(normalized).toHaveLength(5_000);
		expect(elapsedMs).toBeLessThan(500);
	});

	it('locates worst-case leaf media across a 5,000-lesson catalog within bounded time', () => {
		const catalog = buildCatalog(50, 100);
		const t0 = performance.now();
		const found = findLessonLocation(catalog, 'm-49-99');
		const missing = findLessonLocation(catalog, 'm-does-not-exist');
		const elapsedMs = performance.now() - t0;

		expect(found?.courseId).toBe('course-49');
		expect(found?.lesson.path).toBe('course-49/lesson-99');
		expect(missing).toBeNull();
		expect(elapsedMs).toBeLessThan(200);
	});
});
