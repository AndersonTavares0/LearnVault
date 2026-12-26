import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keys } from '@/app/data';
import { PdfMarks } from '@/components/player/pdf-marks';
import { studyDrafts } from '@/components/player/study-drafts';
import type { PdfAnnotation } from '@/lib/transport';
import { admin } from '@/test/render-app';

afterEach(() => {
	cleanup();
	studyDrafts.set({ owner: null, values: {} });
});

const mark = (id: string, page: number, quote: string): PdfAnnotation => ({
	annotationId: id, mediaId: 'm1', page, kind: 'highlight', color: 'yellow', rects: [{ x: 0.1, y: 0.1, width: 0.5, height: 0.05 }], quote, content: '', createdAt: page, updatedAt: page
});

function show(items = [mark('a1', 2, 'Ownership moves values.'), mark('a2', 5, 'Borrowing is explicit.')]) {
	const handlers = { onGo: vi.fn(), onChange: vi.fn(), onDelete: vi.fn(), onRestore: vi.fn(), onSendToNotes: vi.fn(), onExportPdf: vi.fn() };
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	client.setQueryData(keys.session, { user: admin, error: '' });
	const view = render(<QueryClientProvider client={client}><PdfMarks title="Notes.pdf" items={items} page={1} pending={false} {...handlers} /></QueryClientProvider>);
	return { ...handlers, view, client };
}

describe('PdfMarks', () => {
	it('asks before deleting and deletes nothing when cancelled', async () => {
		const { onDelete } = show();
		fireEvent.click(screen.getByRole('button', { name: 'Delete mark on page 2' }));
		const dialog = await screen.findByRole('alertdialog', { name: 'Delete this mark?' });
		expect(onDelete).not.toHaveBeenCalled();
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		expect(onDelete).not.toHaveBeenCalled();
		expect(screen.queryByText(/deleted\./)).toBeNull();
	});

	it('deletes after confirmation and offers to put the mark back', async () => {
		const items = [mark('a1', 2, 'Ownership moves values.')];
		const { onDelete, onRestore } = show(items);
		fireEvent.click(screen.getByRole('button', { name: 'Delete mark on page 2' }));
		fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete mark' }));
		expect(onDelete).toHaveBeenCalledWith('a1');

		const notice = await screen.findByText('Mark on page 2 deleted.');
		expect(notice).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
		expect(onRestore).toHaveBeenCalledWith(items[0]);
		expect(screen.queryByText('Mark on page 2 deleted.')).toBeNull();
	});

	it('only the last deleted mark can be put back', async () => {
		const { onRestore } = show();
		for (const page of [2, 5]) {
			fireEvent.click(screen.getByRole('button', { name: `Delete mark on page ${page}` }));
			fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete mark' }));
		}
		expect(screen.queryByText('Mark on page 2 deleted.')).toBeNull();
		fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
		expect(onRestore).toHaveBeenCalledTimes(1);
		expect(onRestore.mock.calls[0][0].annotationId).toBe('a2');
	});

	it('names the mark when a jump to its page is asked for', () => {
		const { onGo } = show();
		fireEvent.click(screen.getByRole('button', { name: 'Page 5' }));
		expect(onGo).toHaveBeenCalledWith(5, 'a2');
	});

	it('sends a mark to the notes and exports the annotated PDF', () => {
		const { onSendToNotes, onExportPdf } = show();
		fireEvent.click(screen.getByRole('button', { name: 'Send mark on page 2 to notes' }));
		expect(onSendToNotes).toHaveBeenCalledWith(expect.objectContaining({ annotationId: 'a1' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save PDF with marks' }));
		expect(onExportPdf).toHaveBeenCalled();
	});

	it('keeps unsaved mark note edits across unmount and clears the draft only after save succeeds', () => {
		const items = [mark('a1', 2, 'Ownership moves values.')];
		const first = show(items);
		const field = screen.getByRole('textbox', { name: 'Note for the mark on page 2' }) as HTMLTextAreaElement;
		fireEvent.change(field, { target: { value: 'still typing this' } });
		expect(studyDrafts.get().values['mark-edit:a1']).toEqual({ text: 'still typing this' });

		// Simulate session expiry unmounting the panel and returning after sign-in.
		first.view.unmount();
		const second = show(items);
		const restored = screen.getByRole('textbox', { name: 'Note for the mark on page 2' }) as HTMLTextAreaElement;
		expect(restored.value).toBe('still typing this');

		fireEvent.blur(restored);
		expect(second.onChange).toHaveBeenCalledWith('a1', { content: 'still typing this' }, expect.any(Function));
		// Before confirmation (or on a failed save), the typed text must stay in the draft and field.
		expect(studyDrafts.get().values['mark-edit:a1']).toEqual({ text: 'still typing this' });
		expect(restored.value).toBe('still typing this');

		// Once save succeeds, the draft clears.
		const onSuccess = second.onChange.mock.calls[0][2] as () => void;
		onSuccess();
		expect(studyDrafts.get().values['mark-edit:a1']).toBeUndefined();
	});
});
