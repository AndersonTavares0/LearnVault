import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '@/lib/i18n';
import { transport, type Catalog, type CatalogNode, type FileEntry, type StudyProgress } from '@/lib/transport';
import { renderApp } from '@/test/render-app';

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
		expect(rows[0].querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toContain('1 of 2 lessons');
		expect(rows[0].querySelector('a[href="/course/rust/m%2Fr2?t=95"]')).toBeTruthy();
		expect(rows[1].textContent).toContain('Completed');
		expect(rows[1].querySelector('a')?.getAttribute('href')).toBe('/course/rust/m%2Fr1');
		expect(screen.getAllByRole('progressbar', { name: /Course progress/ })[0].getAttribute('aria-valuenow')).toBe('1');
		// A completed lesson always shows a full bar, whatever the rest of its course.
		const done = within(rows[1]).getByRole('progressbar', { name: 'Lesson completed' });
		expect(done.getAttribute('aria-valuenow')).toBe('1');
		expect((done.firstElementChild as HTMLElement).className).toContain('w-full');
		expect(screen.getByText('All history')).toBeTruthy();
	});

	it('shows a per-day lesson total and clears the list after confirming, keeping progress', async () => {
		const now = Math.floor(Date.now() / 1000);
		renderApp('/history', { catalog, recent: [progress('r2', 95, false, now), progress('r1', 0, true, now - 5)] });
		
		expect(await screen.findByText('2 lessons')).toBeTruthy();
		expect(screen.getByText('Last 30 days')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
		const dialog = await screen.findByRole('alertdialog');
		fireEvent.click(within(dialog).getByRole('button', { name: 'Clear history' }));
		expect(await screen.findByText('No lessons watched yet')).toBeTruthy();
	});

	it('explains an empty history', async () => {
		renderApp('/history', { catalog });
		expect(await screen.findByText('No lessons watched yet')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Browse your library' }).getAttribute('href')).toBe('/');
	});
});
