import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { studyDrafts } from '@/components/player/study-drafts';
import { transport, type Catalog, type FileEntry, type StudyNote } from '@/lib/transport';
import { admin, renderApp } from '@/test/render-app';

const media = (name: string): FileEntry => ({ name, path: `c/${name}`, size: 1, mediaId: name, kind: 'media', availability: 'available' });
const catalog: Catalog = {
	complete: true,
	looseFiles: [],
	nodes: [{
		title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [],
		children: ['One', 'Two'].map((title) => ({ title, path: `c/${title}`, role: 'lesson' as const, files: [media(`${title}.mp4`)], looseFiles: [], children: [] }))
	}]
};
const saved = (content: string): StudyNote => ({ noteId: 'n', mediaId: 'One.mp4', positionSeconds: 0, content, createdAt: 1, updatedAt: 1 });
const editor = () => screen.findByLabelText('Note at 0:00') as Promise<HTMLTextAreaElement>;
const write = async (value: string) => {
	fireEvent.click(await screen.findByRole('button', { name: 'New note' }));
	fireEvent.change(await editor(), { target: { value } });
};
const leaving = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

beforeEach(() => {
	localStorage.clear();
	vi.spyOn(transport, 'mediaCapabilities').mockResolvedValue({ transcoding: false });
	vi.spyOn(transport, 'studyProgress').mockImplementation(async (mediaId) => ({ mediaId, positionSeconds: 0, completed: false, updatedAt: 1, recorded: false }));
	vi.spyOn(transport, 'listNotes').mockResolvedValue([]);
	vi.spyOn(transport, 'listBookmarks').mockResolvedValue([]);
	vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
	vi.spyOn(transport, 'rewardSummary').mockRejectedValue(new Error('not needed'));
});
afterEach(() => {
	cleanup();
	studyDrafts.set({ owner: null, values: {} });
	vi.restoreAllMocks();
});

describe('unsaved study text', () => {
	it('comes back after another lesson, warns before the page closes and stays out of storage', async () => {
		const { router } = renderApp('/course/c/c%2FOne', { catalog });
		await write('Half a thought');
		expect(leaving()).toBe(true);
		await act(() => router.navigate('/course/c/c%2FTwo'));
		expect(await screen.findByRole('button', { name: 'New note' })).toBeTruthy();
		await act(() => router.navigate('/course/c/c%2FOne'));
		expect((await editor()).value).toBe('Half a thought');
		expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('Half a thought');
		fireEvent.change(await editor(), { target: { value: '' } });
		expect(leaving()).toBe(false);
	});

	it('survives an expired session of the same account but is never shown to another one', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		await write('Private');
		cleanup();
		renderApp('/course/c/c%2FOne', { catalog });
		expect((await editor()).value).toBe('Private');
		cleanup();
		renderApp('/course/c/c%2FOne', { catalog, user: { ...admin, userId: 'u2', username: 'ana' } });
		expect(await screen.findByRole('button', { name: 'New note' })).toBeTruthy();
		expect(leaving()).toBe(false);
		cleanup();
		renderApp('/course/c/c%2FOne', { catalog });
		expect(await screen.findByRole('button', { name: 'New note' })).toBeTruthy();
	});

	it('keeps what is typed while the note before it is being saved', async () => {
		let finish = (_: StudyNote) => {};
		const create = vi.spyOn(transport, 'createNote').mockReturnValue(new Promise((resolve) => { finish = resolve; }));
		renderApp('/course/c/c%2FOne', { catalog });
		await write('First idea');
		fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
		await waitFor(() => expect(create).toHaveBeenCalledWith('One.mp4', 0, 'First idea'));
		fireEvent.change(await editor(), { target: { value: 'First idea and the second' } });
		await act(async () => finish(saved('First idea')));
		expect(await screen.findByText('Note saved')).toBeTruthy();
		expect((await editor()).value).toBe('and the second');
	});

	it('puts an unfinished card aside instead of dropping it, and brings it back', async () => {
		vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
		vi.mocked(transport.listFlashcards).mockResolvedValue([{ cardId: 'k', mediaId: 'One.mp4', positionSeconds: null, front: 'Saved question', back: 'Saved answer', intervalDays: 0, nextDue: 1, createdAt: 1, updatedAt: 1 }]);
		const { router } = renderApp('/course/c/c%2FOne', { catalog });
		await write('A note');
		fireEvent.click(await screen.findByRole('tab', { name: /^Cards/ }));
		const front = () => screen.getByLabelText('Front: question or concept') as HTMLTextAreaElement;
		fireEvent.change(front(), { target: { value: 'Half a question' } });
		await act(() => router.navigate('/course/c/c%2FTwo'));
		await act(() => router.navigate('/course/c/c%2FOne'));
		expect(front().value).toBe('Half a question');
		// Editing a card, a note turned into a card and Escape all need the form.
		fireEvent.click(await screen.findByRole('button', { name: 'Edit card: Saved question' }));
		expect(front().value).toBe('Saved question');
		fireEvent.click(screen.getByRole('tab', { name: /^Notes/ }));
		fireEvent.click(screen.getByRole('button', { name: 'Make card' }));
		expect((screen.getByLabelText('Back: answer or explanation') as HTMLTextAreaElement).value).toBe('A note');
		fireEvent.click(screen.getByRole('button', { name: 'Bring it back' }));
		expect(front().value).toBe('Half a question');
		fireEvent.keyDown(front(), { key: 'Escape' });
		expect(front().value).toBe('');
		fireEvent.click(screen.getByRole('button', { name: 'Bring it back' }));
		expect(front().value).toBe('Half a question');
		expect(screen.queryByRole('button', { name: 'Bring it back' })).toBeNull();
	});
});
