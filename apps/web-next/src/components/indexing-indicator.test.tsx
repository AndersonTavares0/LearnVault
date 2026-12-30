import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { transport, type IndexingSnapshot } from '@/lib/transport';
import { renderApp, admin } from '@/test/render-app';

const running: IndexingSnapshot = {
	status: 'running',
	startedAt: 1_760_000_000,
	finishedAt: null,
	changedAt: null,
	checkedAt: 1_760_000_050,
	progress: { filesSeen: 12, added: 3, changed: 1, removed: 0, moved: 1, probed: 0 },
	coursesTotal: 2,
	coursesCompleted: 1,
	lastError: null,
	cancelable: true
};

const failed: IndexingSnapshot = { ...running, status: 'error', finishedAt: 1_760_000_100, lastError: 'course_unavailable' };
const idle: IndexingSnapshot = { ...running, status: 'idle', startedAt: null, finishedAt: null, lastError: null };

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('indexing indicator', () => {
	it('shows live progress and lets an administrator cancel the run', async () => {
		vi.spyOn(transport, 'indexingStatus').mockResolvedValue(running);
		const cancel = vi.spyOn(transport, 'cancelIndexing').mockResolvedValue(true);

		renderApp('/', { user: admin });
		const region = await screen.findByRole('region', { name: 'Library indexing' });
		expect(region.textContent).toContain('Indexing your library');
		expect(region.textContent).toContain('12 files seen');
		expect(region.textContent).toContain('3 added');
		expect(region.textContent).not.toContain('removed');
		expect(region.textContent).toContain('Covers and durations ready for 1 of 2 courses.');

		fireEvent.click(screen.getByRole('button', { name: 'Cancel indexing' }));
		await waitFor(() => expect(cancel).toHaveBeenCalled());
	});

	it('refreshes the catalog during a run that finds lessons', async () => {
		vi.spyOn(transport, 'indexingStatus').mockResolvedValue(running);
		const catalog = vi.spyOn(transport, 'catalog');

		renderApp('/', { user: admin });
		await waitFor(() => expect(catalog).toHaveBeenCalledTimes(1));
	});

	it('leaves the catalog alone while a run finds nothing new', async () => {
		vi.spyOn(transport, 'indexingStatus').mockResolvedValue({ ...running, progress: { ...running.progress, added: 0, changed: 0, moved: 0 } });
		const catalog = vi.spyOn(transport, 'catalog');

		renderApp('/', { user: admin });
		const region = await screen.findByRole('region', { name: 'Library indexing' });
		expect(region.textContent).not.toMatch(/ 0 (added|changed|removed)/);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(catalog).not.toHaveBeenCalled();
	});

	it('reports a failed run to members without offering the admin action', async () => {
		vi.spyOn(transport, 'indexingStatus').mockResolvedValue(failed);
		const cancel = vi.spyOn(transport, 'cancelIndexing').mockResolvedValue(true);

		renderApp('/', { user: { userId: 'u2', username: 'sam', role: 'member', isAdmin: false, mustChangeCredentials: false } });
		const region = await screen.findByRole('region', { name: 'Library indexing' });
		expect(region.textContent).toContain('A course source could not be reached');
		expect(region.textContent).toContain('1 of 2 courses indexed.');
		expect(screen.queryByRole('link', { name: 'Open library' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Cancel indexing' })).toBeNull();
		expect(cancel).not.toHaveBeenCalled();
	});

	it('links administrators to the library when indexing fails', async () => {
		vi.spyOn(transport, 'indexingStatus').mockResolvedValue(failed);
		renderApp('/', { user: admin });
		expect((await screen.findByRole('link', { name: 'Open library' })).getAttribute('href')).toBe('/library');
	});

	it('does not offer cancellation for a manual rescan', async () => {
		vi.spyOn(transport, 'indexingStatus').mockResolvedValue({ ...running, cancelable: false });
		const cancel = vi.spyOn(transport, 'cancelIndexing').mockResolvedValue(true);
		renderApp('/', { user: admin });
		expect(await screen.findByRole('region', { name: 'Library indexing' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Cancel indexing' })).toBeNull();
		expect(cancel).not.toHaveBeenCalled();
	});

	it('asks for the catalog again only when a run changed it after the page loaded', async () => {
		const done: IndexingSnapshot = { ...running, status: 'done', finishedAt: 1_760_000_000, changedAt: 1_759_000_000 };
		const status = vi.spyOn(transport, 'indexingStatus').mockResolvedValue(done);
		const catalog = vi.spyOn(transport, 'catalog');
		const { client } = renderApp('/', { user: admin });
		const poll = async (next: IndexingSnapshot) => {
			status.mockResolvedValue(next);
			await act(async () => { await client.refetchQueries({ queryKey: ['indexing'] }); });
		};

		await waitFor(() => expect(status).toHaveBeenCalled());
		await poll({ ...done, finishedAt: 1_760_000_300, checkedAt: 1_760_000_310 });
		expect(catalog).not.toHaveBeenCalled();
		// The run that found something is seen through the empty run that followed it.
		await poll({ ...done, finishedAt: 1_760_000_900, changedAt: 1_760_000_600, checkedAt: 1_760_000_910 });
		await waitFor(() => expect(catalog).toHaveBeenCalledTimes(1));
	});

	it('asks again when the run finished while the page was loading', async () => {
		vi.spyOn(transport, 'indexingStatus').mockResolvedValue({ ...running, status: 'done', finishedAt: 1_760_000_050, changedAt: 1_760_000_050 });
		const catalog = vi.spyOn(transport, 'catalog');
		renderApp('/', { user: admin });
		await waitFor(() => expect(catalog).toHaveBeenCalledTimes(1));
	});

	it('stays quiet when no job is running or failed', async () => {
		vi.spyOn(transport, 'indexingStatus').mockResolvedValue(idle);

		renderApp('/', { user: admin });
		await screen.findByRole('heading', { level: 1 });
		await waitFor(() => expect(transport.indexingStatus).toHaveBeenCalled());
		expect(screen.queryByRole('region', { name: 'Library indexing' })).toBeNull();
	});
});
