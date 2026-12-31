import { describe, expect, it } from 'vitest';
import { matchCourse, normalizeForSearch } from './search';
import type { CatalogNode } from './transport';

function node(title: string, role = 'category', children: CatalogNode[] = []): CatalogNode {
	return { title, path: title.toLowerCase().replace(/\s+/g, '-'), role, files: [], looseFiles: [], children };
}

const course = node('Aulas de JavaScript', 'course', [
	node('Fundamentos', 'module', [node('Introdução', 'lesson')]),
	node('Avançado', 'module', [node('Closures', 'lesson'), node('Iteradores', 'lesson')]),
	node('Vazio', 'module')
]);

describe('normalizeForSearch', () => {
	it('strips diacritics and case', () => {
		expect(normalizeForSearch('Programação')).toBe('programacao');
		expect(normalizeForSearch('PROGRAMAÇÃO')).toBe('programacao');
	});
});

describe('matchCourse', () => {
	const match = (query: string) => matchCourse(course, normalizeForSearch(query));

	it('prefers the course title', () => {
		expect(match('javascript')).toEqual({ kind: 'course', title: 'Aulas de JavaScript', lessonPath: null });
	});

	it('names the lesson that matched, without the diacritics typed in the catalog', () => {
		expect(match('introducao')).toEqual({ kind: 'lesson', title: 'Introdução', lessonPath: 'introdução' });
	});

	it('opens the first lesson of a module that matched', () => {
		expect(match('avançado')).toEqual({ kind: 'module', title: 'Avançado', lessonPath: 'closures' });
		expect(match('vazio')).toEqual({ kind: 'module', title: 'Vazio', lessonPath: null });
	});

	it('returns the first match in course order, or nothing', () => {
		expect(match('o')?.title).toBe('Fundamentos');
		expect(match('inexistente')).toBeNull();
	});
});
