import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '@/lib/i18n';
import { transport, type Catalog, type CatalogNode, type FileEntry, type StudyProgress } from '@/lib/transport';
import { admin, renderApp } from '@/test/render-app';

const media = (id: string): FileEntry => ({ name: `${id}.mp4`, path: `m/${id}.mp4`, size: 1, mediaId: id, kind: 'media', availability: 'available' });
const lesson = (id: string, title: string): CatalogNode => ({ title, path: `m/${id}`, role: 'lesson', files: [media(id)], looseFiles: [], children: [] });
const catalog: Catalog = {
	complete: true,
	looseFiles: [],
	nodes: [{ title: 'Rust from zero', path: 'rust', role: 'course', courseId: 'rust', files: [], looseFiles: [], children: [lesson('r1', 'Ownership'), lesson('r2', 'Borrowing')] }]
};
const progress = (mediaId: string, positionSeconds: number, completed: boolean, updatedAt: number): StudyProgress => ({ mediaId, positionSeconds, completed, updatedAt, recorded: true });

afterEach(() => {
	cleanup();
	localStorage.clear();
	setLocale('en');
});

describe('Watch history', () => {
	it('distinguishes a failed history load from no activity and retries', async () => {
		const state = vi.spyOn(transport, 'studyState')
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValue({ items: [], nextCursor: null });
		const { client } = renderApp('/history', { catalog });
		void client.invalidateQueries({ queryKey: ['recent'] });
		expect(await screen.findByText('Could not load your history.')).toBeTruthy();
		expect(screen.queryByText('No lessons watched yet')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('No lessons watched yet')).toBeTruthy();
		await waitFor(() => expect(state).toHaveBeenCalledTimes(2));
	});

	it('lists watched lessons by recency with position, completion and a resume link', async () => {
		renderApp('/history', { catalog, recent: [progress('r2', 95, false, 2), progress('r1', 0, true, 1)] });

		expect(await screen.findByRole('heading', { name: 'Watch history' })).toBeTruthy();
		const rows = within(screen.getByRole('list', { name: 'Watched lessons' })).getAllByRole('listitem');
		expect(rows.map((row) => row.textContent)).toEqual([
			expect.stringContaining('Borrowing'),
			expect.stringContaining('Ownership')
		]);
		expect(rows[0].textContent).toContain('Stopped at 1:35');
		expect(within(rows[0]).getByRole('link', { name: 'Borrowing' }).getAttribute('href')).toBe('/course/rust/m%2Fr2?t=95');
		expect(rows[1].textContent).toContain('Completed');
		expect(rows[1].textContent).not.toContain('Resume');
		expect(within(rows[1]).getByRole('link').getAttribute('href')).toBe('/course/rust/m%2Fr1');
		expect(screen.getByText('2 lessons opened')).toBeTruthy();
	});

	it('shows a per-day lesson total and clears the list after confirming, keeping progress', async () => {
		const now = Math.floor(Date.now() / 1000);
		renderApp('/history', { catalog, recent: [progress('r2', 95, false, now), progress('r1', 0, true, now - 5)] });
		
		expect(await screen.findByText('2 lessons')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
		const dialog = await screen.findByRole('alertdialog');
		fireEvent.click(within(dialog).getByRole('button', { name: 'Clear history' }));
		expect(await screen.findByText('Your history is clear')).toBeTruthy();
		// Another account in this browser keeps its own list.
		cleanup();
		renderApp('/history', { catalog, user: { ...admin, userId: 'u2' }, recent: [progress('r2', 95, false, now)] });
		expect(await screen.findByRole('link', { name: 'Borrowing' })).toBeTruthy();
	});

	it('shows thirty rows first, keeps the day total, and moves focus to the first new row', async () => {
		const many: Catalog = { ...catalog, nodes: [{ ...catalog.nodes[0], children: Array.from({ length: 40 }, (_, n) => lesson(`l${n}`, `Topic ${n}`)) }] };
		renderApp('/history', { catalog: many, recent: Array.from({ length: 40 }, (_, n) => progress(`l${n}`, 5, false, 1000 - n)) });
		expect(await screen.findAllByRole('link', { name: /^Topic / })).toHaveLength(30);
		expect(screen.getByText('40 lessons')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show 10 more' }));
		expect(screen.getAllByRole('link', { name: /^Topic / })).toHaveLength(40);
		expect(document.activeElement?.textContent).toBe('Topic 30');
		fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing here' } });
		fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
		expect(screen.getAllByRole('link', { name: /^Topic / })).toHaveLength(30);
	});

	it('explains an empty history', async () => {
		renderApp('/history', { catalog });
		expect(await screen.findByText('No lessons watched yet')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Browse your library' }).getAttribute('href')).toBe('/library');
	});
});
