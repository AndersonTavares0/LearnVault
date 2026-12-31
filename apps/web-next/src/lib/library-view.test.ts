import { describe, expect, it } from 'vitest';
import {
	LIBRARY_SORTS,
	LIBRARY_SORT_STORAGE_KEY,
	LIBRARY_VIEWS,
	LIBRARY_VIEW_STORAGE_KEY,
	parseLibrarySort,
	parseLibraryView,
	persistLibrarySort,
	persistLibraryView,
	readLibrarySort,
	readLibraryView
} from './library-view';

describe('parseLibraryView', () => {
	it('accepts every known view', () => {
		for (const view of LIBRARY_VIEWS) expect(parseLibraryView(view)).toBe(view);
	});

	it('opens a removed view as the closest one kept', () => {
		expect(parseLibraryView('compact')).toBe('list');
		expect(parseLibraryView('shelf')).toBe('covers');
	});

	it('rejects unknown, empty and non-string values', () => {
		expect(parseLibraryView('grid')).toBeNull();
		expect(parseLibraryView('')).toBeNull();
		expect(parseLibraryView(null)).toBeNull();
		expect(parseLibraryView(undefined)).toBeNull();
		expect(parseLibraryView(3)).toBeNull();
	});
});

describe('readLibraryView / persistLibraryView', () => {
	it('falls back to the course grid when storage is missing or invalid', () => {
		expect(readLibraryView(null)).toBe('covers');
		expect(readLibraryView({ getItem: () => 'invalid' })).toBe('covers');
		expect(readLibraryView({ getItem: () => null })).toBe('covers');
	});

	it('reads a persisted view', () => {
		expect(readLibraryView({ getItem: (key) => (key === LIBRARY_VIEW_STORAGE_KEY ? 'list' : null) })).toBe('list');
	});

	it('persists and reports write failures without throwing', () => {
		const writes: Array<[string, string]> = [];
		expect(persistLibraryView({ setItem: (key, value) => { writes.push([key, value]); } }, 'list')).toBe(true);
		expect(writes).toEqual([[LIBRARY_VIEW_STORAGE_KEY, 'list']]);
		expect(persistLibraryView(null, 'list')).toBe(false);
		expect(persistLibraryView({ setItem: () => { throw new Error('quota'); } }, 'list')).toBe(false);
	});
});

describe('library sort', () => {
	it('accepts every known sort and rejects the rest', () => {
		for (const sort of LIBRARY_SORTS) expect(parseLibrarySort(sort)).toBe(sort);
		expect(parseLibrarySort('newest')).toBeNull();
		expect(parseLibrarySort(null)).toBeNull();
	});

	it('defaults to recent and reads a stored sort', () => {
		expect(readLibrarySort(null)).toBe('recent');
		expect(readLibrarySort({ getItem: () => 'invalid' })).toBe('recent');
		expect(readLibrarySort({ getItem: (key) => (key === LIBRARY_SORT_STORAGE_KEY ? 'title' : null) })).toBe('title');
	});

	it('persists and reports write failures without throwing', () => {
		const writes: Array<[string, string]> = [];
		expect(persistLibrarySort({ setItem: (key, value) => { writes.push([key, value]); } }, 'progress')).toBe(true);
		expect(writes).toEqual([[LIBRARY_SORT_STORAGE_KEY, 'progress']]);
		expect(persistLibrarySort(null, 'title')).toBe(false);
		expect(persistLibrarySort({ setItem: () => { throw new Error('quota'); } }, 'recent')).toBe(false);
	});
});
