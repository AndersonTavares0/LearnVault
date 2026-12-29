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

function renderNotes() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	client.setQueryData(keys.session, { user: admin, error: '' });
	return render(
		<QueryClientProvider client={client}>
			<MemoryRouter>
				<StudyNotes mediaId="m1" currentTime={15} onSeek={vi.fn()} addRequest={0} />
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
});
