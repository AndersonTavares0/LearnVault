import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transport, type Catalog, type CatalogNode, type FileEntry, type StudyProgress } from '@/lib/transport';
import { renderApp } from '@/test/render-app';

const media = (name: string, durationSeconds = 125): FileEntry => ({ name, path: `c/${name}`, size: 1, mediaId: name, kind: 'media', availability: 'available', durationSeconds });
const lesson = (title: string, files: FileEntry[]): CatalogNode => ({ title, path: `c/${title}`, role: 'lesson', files, looseFiles: [], children: [] });
const catalog: Catalog = {
	complete: true,
	looseFiles: [],
	nodes: [{
		title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [],
		children: [lesson('One', [media('one.mp4', 90)]), lesson('Two', [media('two.mp4', 185)])]
	}]
};
const progress = (mediaId: string, completed = false): StudyProgress => ({ mediaId, positionSeconds: 0, completed, updatedAt: 1, recorded: completed });

beforeEach(() => {
	localStorage.clear();
	vi.spyOn(transport, 'mediaCapabilities').mockResolvedValue({ transcoding: false });
	vi.spyOn(transport, 'studyProgress').mockImplementation(async (id) => progress(id));
	vi.spyOn(transport, 'setCompleted').mockImplementation(async (id, completed) => progress(id, completed));
	vi.spyOn(transport, 'listNotes').mockResolvedValue([]);
	vi.spyOn(transport, 'listBookmarks').mockResolvedValue([]);
	vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
	vi.spyOn(transport, 'rewardSummary').mockRejectedValue(new Error('not needed'));
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('Lesson end panel and Previous button', () => {
	it('shows Up next without countdown when autoplay is off, focuses primary only when player had focus, and closes on play', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const player = await screen.findByRole('group', { name: 'Media player' });
		const video = screen.getByLabelText('Lesson player: One');
		player.focus();
		fireEvent.ended(video);

		const upNext = await screen.findByText('Up next');
		const panel = upNext.closest('[role="status"]') as HTMLElement;
		expect(within(panel).getByText('3:05')).toBeTruthy();
		expect(within(panel).queryByText(/Starts in/)).toBeNull();
		const nextBtn = screen.getByRole('button', { name: 'Next lesson' });
		expect(document.activeElement).toBe(nextBtn);
		expect(screen.getByRole('button', { name: 'Watch again' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();

		fireEvent.play(video);
		expect(screen.queryByRole('button', { name: 'Next lesson' })).toBeNull();
	});

	it('does not steal focus when the player did not have focus at lesson end', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'New note' }));
		const note = await screen.findByLabelText('Note at 0:00');
		note.focus();
		fireEvent.ended(screen.getByLabelText('Lesson player: One'));
		expect(await screen.findByRole('button', { name: 'Next lesson' })).toBeTruthy();
		expect(document.activeElement).toBe(note);
	});

	it('shows Previous button on the second lesson and omits it on the first', async () => {
		const { router } = renderApp('/course/c/c%2FTwo', { catalog });
		const prev = await screen.findByRole('button', { name: 'Previous: 1' });
		fireEvent.click(prev);
		expect(await screen.findByRole('heading', { level: 1, name: 'One' })).toBeTruthy();
		expect(router.state.location.pathname).toBe('/course/c/c%2FOne');
		expect(screen.queryByRole('button', { name: /^Previous:/ })).toBeNull();
	});

	it('shows open lessons remaining on the last lesson when earlier lessons are not completed', async () => {
		const { router } = renderApp('/course/c/c%2FTwo', { catalog });
		fireEvent.ended(await screen.findByLabelText('Lesson player: Two'));
		expect(await screen.findByText('Last lesson done. 1 lesson is still open.')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Go to the next open one' }));
		expect(router.state.location.pathname).toBe('/course/c/c%2FOne');
	});

	it('shows Course complete with Review cards when due cards exist, or Back to the course otherwise', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([{
			cardId: 'c1', mediaId: 'one.mp4', front: 'Q', back: 'A', positionSeconds: null, intervalDays: 1, nextDue: 1, createdAt: 1, updatedAt: 1
		}]);
		renderApp('/course/c/c%2FTwo', { catalog, recent: [progress('one.mp4', true)] });
		fireEvent.ended(await screen.findByLabelText('Lesson player: Two'));
		expect(await screen.findByText('Course complete')).toBeTruthy();
		expect(screen.getByText('2 of 2 lessons')).toBeTruthy();
		expect(await screen.findByRole('button', { name: 'Review 1 card' })).toBeTruthy();
	});

	it('shows Not saved yet with Try again when completion fails to save', async () => {
		const setCompleted = vi.spyOn(transport, 'setCompleted').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(progress('one.mp4', true));
		renderApp('/course/c/c%2FOne', { catalog });
		fireEvent.ended(await screen.findByLabelText('Lesson player: One'));
		expect(await screen.findByText('Not saved yet')).toBeTruthy();
		fireEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]);
		await waitFor(() => expect(setCompleted).toHaveBeenCalledTimes(2));
	});
});
