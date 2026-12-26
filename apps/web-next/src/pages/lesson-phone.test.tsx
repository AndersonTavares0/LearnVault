import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transport, type Catalog, type FileEntry } from '@/lib/transport';
import { renderApp } from '@/test/render-app';

const media = (name: string): FileEntry => ({ name, path: `c/${name}`, size: 1, mediaId: name, kind: 'media', availability: 'available' });
const catalog: Catalog = {
	complete: true,
	looseFiles: [],
	nodes: [{
		title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [],
		children: [{ title: 'One', path: 'c/One', role: 'lesson', files: [media('one.mp4')], looseFiles: [], children: [] }]
	}]
};

beforeEach(() => {
	localStorage.clear();
	vi.spyOn(transport, 'mediaCapabilities').mockResolvedValue({ transcoding: false });
	vi.spyOn(transport, 'studyProgress').mockImplementation(async (id) => ({ mediaId: id, positionSeconds: 0, completed: false, updatedAt: 1, recorded: false }));
	vi.spyOn(transport, 'listNotes').mockResolvedValue([]);
	vi.spyOn(transport, 'listBookmarks').mockResolvedValue([]);
	vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
	vi.spyOn(transport, 'rewardSummary').mockRejectedValue(new Error('not needed'));
	vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width'), addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('lesson page on a phone', () => {
	it('keeps the study tools in a bottom sheet that opens from its tabs and handle', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const handle = await screen.findByRole('button', { name: 'Open study panel' });
		expect(handle.getAttribute('aria-expanded')).toBe('false');
		// One "Mark as completed" button, in the page body instead of the header.
		expect(screen.getAllByRole('button', { name: 'Mark as completed' })).toHaveLength(1);
		// At rest the sheet is only its handle and tabs: nothing in it covers or competes with the page.
		expect(screen.queryByRole('tabpanel')).toBeNull();
		fireEvent.click(screen.getByRole('tab', { name: /Contents/ }));
		expect(screen.getByRole('tabpanel')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Close study panel' }).getAttribute('aria-expanded')).toBe('true');
		fireEvent.click(screen.getByRole('button', { name: 'Close study panel' }));
		expect(screen.getByRole('button', { name: 'Open study panel' })).toBeTruthy();

		const tab = screen.getByRole('tab', { name: /Notes/ });
		fireEvent.click(tab);
		fireEvent.keyDown(tab, { key: 'Escape' });
		expect(screen.getByRole('button', { name: 'Open study panel' })).toBeTruthy();
		expect(screen.queryByRole('tabpanel')).toBeNull();
	});

	it('scrolls the phone sheet back to the top when making a card from a note', async () => {
		vi.spyOn(transport, 'listNotes').mockResolvedValue([{ noteId: 'n1', mediaId: 'one.mp4', content: 'Remember this', positionSeconds: 12, createdAt: 1, updatedAt: 1 }]);
		renderApp('/course/c/c%2FOne', { catalog });
		fireEvent.click(await screen.findByRole('tab', { name: /Notes/ }));
		const make = await screen.findByRole('button', { name: /Make card from note/ });
		const scroller = make.closest('.overflow-y-auto') as HTMLElement;
		expect(scroller).toBeTruthy();
		scroller.scrollTop = 240;
		fireEvent.click(make);
		expect(scroller.scrollTop).toBe(0);
		expect(screen.getByRole('tab', { name: /Cards/, selected: true })).toBeTruthy();
	});
});
