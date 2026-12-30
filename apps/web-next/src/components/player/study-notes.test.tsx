import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keys } from '@/app/data';
import { StudyNotes } from '@/components/player/study-notes';
import { studyDrafts } from '@/components/player/study-drafts';
import { Toaster } from '@/components/ui/toaster';
import { setLocale } from '@/lib/i18n';
import { transport, type StudyNote } from '@/lib/transport';
import { flushDeletes, setDeleteOwner } from '@/lib/undo';
import { admin } from '@/test/render-app';

const note = (noteId: string, content = `note ${noteId}`): StudyNote => ({
	noteId,
	mediaId: 'm1',
	positionSeconds: 15,
	content,
	createdAt: 100,
	updatedAt: 100
});

function renderNotes(props: { onTypingStart?: () => void; onTypingEnd?: () => void } = {}) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	client.setQueryData(keys.session, { user: admin, error: '' });
	return render(
		<QueryClientProvider client={client}>
			<MemoryRouter>
				<StudyNotes mediaId="m1" currentTime={15} onSeek={vi.fn()} addRequest={0} onTypingStart={props.onTypingStart} onTypingEnd={props.onTypingEnd} />
				<Toaster />
			</MemoryRouter>
		</QueryClientProvider>
	);
}

afterEach(() => {
	setDeleteOwner(null);
	setLocale('en');
	studyDrafts.set({ owner: null, values: {} });
	cleanup();
	vi.restoreAllMocks();
});

describe('lesson StudyNotes', () => {
	it('returns focus to the note editor after saving a note', async () => {
		vi.spyOn(transport, 'listNotes').mockResolvedValue([]);
		vi.spyOn(transport, 'createNote').mockResolvedValue(note('n1', 'Remember this'));
		renderNotes();
		fireEvent.click(screen.getByRole('button', { name: 'New note' }));
		const field = await screen.findByLabelText(/Note at/);
		fireEvent.change(field, { target: { value: 'Remember this' } });
		const save = screen.getByRole('button', { name: 'Save note' });
		save.focus();
		fireEvent.click(save);
		await waitFor(() => expect(document.activeElement).toBe(field));
	});

	it('deletes a note with Undo and restores focus to New note', async () => {
		setDeleteOwner(admin.userId);
		vi.spyOn(transport, 'listNotes').mockResolvedValue([note('n1', 'Keep this')]);
		const remove = vi.spyOn(transport, 'deleteNote').mockResolvedValue(undefined);
		renderNotes();
		const del = await screen.findByRole('button', { name: /Delete note/ });
		del.focus();
		fireEvent.click(del);
		expect(screen.queryByText('Keep this')).toBeNull();
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New note' })));
		fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
		expect(await screen.findByText('Keep this')).toBeTruthy();
		expect(remove).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('button', { name: /Delete note/ }));
		await flushDeletes();
		await waitFor(() => expect(remove).toHaveBeenCalledWith('n1'));
	});

	it('notifies when typing starts and ends across create, close, edit cancel and save', async () => {
		vi.spyOn(transport, 'listNotes').mockResolvedValue([note('n1', 'Initial note')]);
		vi.spyOn(transport, 'createNote').mockResolvedValue(note('n2', 'Second note'));
		vi.spyOn(transport, 'updateNote').mockResolvedValue(note('n1', 'Updated note'));
		const onTypingStart = vi.fn();
		const onTypingEnd = vi.fn();
		renderNotes({ onTypingStart, onTypingEnd });

		// New note composer: type then close editor
		fireEvent.click(await screen.findByRole('button', { name: 'New note' }));
		const draft = await screen.findByLabelText(/Note at/);
		fireEvent.change(draft, { target: { value: 'Draft text' } });
		expect(onTypingStart).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByRole('button', { name: 'Close editor' }));
		expect(onTypingEnd).toHaveBeenCalledTimes(1);

		// Reopen and save
		fireEvent.click(screen.getByRole('button', { name: 'Continue draft' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
		await waitFor(() => expect(onTypingEnd).toHaveBeenCalledTimes(2));

		// Edit existing note: type then cancel
		fireEvent.click(await screen.findByRole('button', { name: /Edit note/ }));
		const editField = await screen.findByLabelText('Note text');
		fireEvent.change(editField, { target: { value: 'Updated note' } });
		expect(onTypingStart).toHaveBeenCalledTimes(2);
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(onTypingEnd).toHaveBeenCalledTimes(3);

		// Edit existing note: type then save
		fireEvent.click(screen.getByRole('button', { name: /Edit note/ }));
		const editField2 = await screen.findByLabelText('Note text');
		fireEvent.change(editField2, { target: { value: 'Updated note' } });
		expect(onTypingStart).toHaveBeenCalledTimes(3);
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(onTypingEnd).toHaveBeenCalledTimes(4));
	});
});
