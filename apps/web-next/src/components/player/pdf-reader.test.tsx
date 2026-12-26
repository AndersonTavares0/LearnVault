import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keys } from '@/app/data';
import { studyDrafts } from '@/components/player/study-drafts';
import { fakePdfjs } from '@/test/fake-pdfjs';
import { admin } from '@/test/render-app';
import { createDefaultPlayerPreferences } from '@/lib/player-preferences';
import { transport, type FileEntry, type PdfAnnotation } from '@/lib/transport';
import { PdfReader } from './pdf-reader';

vi.mock('pdfjs-dist', () => fakePdfjs(5));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/worker.js' }));

const file: FileEntry = { name: 'reading.pdf', path: 'c/reading.pdf', size: 1000, mediaId: 'reading', kind: 'material', availability: 'available' };
const mark = (id: string, page: number): PdfAnnotation => ({ annotationId: id, mediaId: 'reading', page, kind: 'highlight', color: 'green', rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.02 }], quote: `quote ${id}`, content: '', createdAt: 1, updatedAt: 1 });

afterEach(() => {
	cleanup();
	studyDrafts.set({ owner: null, values: {} });
	vi.restoreAllMocks();
});

const open = async (props: Partial<{ initialPage: number | null; onPage: (page: number, pages: number) => void; onPreferencesChange: (next: unknown) => void; leftOpen: boolean; rightOpen: boolean; course: ReactNode }> = {}) => {
	const onPage = props.onPage ?? vi.fn();
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	client.setQueryData(keys.session, { user: admin, error: '' });
	render(<QueryClientProvider client={client}><PdfReader file={file} courseId="c" initialPage={props.initialPage ?? null} onPage={onPage} preferences={createDefaultPlayerPreferences()} onPreferencesChange={props.onPreferencesChange ?? vi.fn()} leftOpen={props.leftOpen} rightOpen={props.rightOpen} course={props.course} /></QueryClientProvider>);
	await screen.findByText('of 5');
	return onPage;
};

describe('PdfReader', () => {
	it('opens on the first page and reports each page it moves to', async () => {
		const onPage = await open();
		expect(screen.getByRole('radio', { name: 'Continuous', checked: true })).toBeTruthy();
		await waitFor(() => expect(onPage).toHaveBeenCalledWith(1, 5));
		fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('2');
		expect(onPage).toHaveBeenLastCalledWith(2, 5);
		fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('1');
	});

	it('starts on the saved page and keeps typed pages inside the document', async () => {
		await open({ initialPage: 4 });
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('4');
		fireEvent.change(screen.getByLabelText('Page'), { target: { value: '99' } });
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('5');
		expect((screen.getByRole('button', { name: 'Next page' }) as HTMLButtonElement).disabled).toBe(true);
	});

	it('moves with the keyboard and changes zoom', async () => {
		await open();
		const reader = screen.getByRole('group', { name: 'PDF page' });
		fireEvent.keyDown(reader, { key: 'End' });
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('5');
		fireEvent.keyDown(reader, { key: 'Home' });
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('1');
		expect(screen.getByText('Fit')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
		expect(screen.getByText('125%')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Fit to width' }));
		expect(screen.getByText('Fit')).toBeTruthy();
	});

	it('moves a page with j and k, jumps with g and G and opens the shortcut sheet with ?', async () => {
		await open();
		const reader = screen.getByRole('group', { name: 'PDF page' });
		fireEvent.keyDown(reader, { key: 'j' });
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('2');
		fireEvent.keyDown(reader, { key: 'k' });
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('1');
		fireEvent.keyDown(reader, { key: 'G' });
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('5');
		fireEvent.keyDown(reader, { key: 'g' });
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('1');
		fireEvent.keyDown(reader, { key: '?' });
		expect(await screen.findByRole('dialog')).toBeTruthy();
	});

	it('lists the marks, jumps to their page and deletes one', async () => {
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([mark('a1', 4), mark('a2', 2)]);
		const remove = vi.spyOn(transport, 'deletePdfAnnotation').mockResolvedValue(undefined);
		await open();
		expect(await screen.findByText('quote a2')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Page 4' }));
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('4');
		fireEvent.click(screen.getByRole('button', { name: 'Delete mark on page 2' }));
		// Deleting asks first; nothing is removed until it is confirmed.
		expect(remove).not.toHaveBeenCalled();
		fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete mark' }));
		await waitFor(() => expect(remove).toHaveBeenCalledWith('a2'));
	});

	it('shows the mark actions only while text is selected, and switches reading mode and theme', async () => {
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([]);
		const onPreferencesChange = vi.fn();
		await open({ onPreferencesChange });
		expect(screen.queryByRole('toolbar', { name: 'Actions for the selection' })).toBeNull();
		expect(await screen.findByText(/No marks yet/)).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Yellow', pressed: true })).toBeTruthy();
		fireEvent.click(screen.getByRole('radio', { name: 'Single page' }));
		expect(onPreferencesChange).toHaveBeenLastCalledWith(expect.objectContaining({ pdfView: 'single' }));
		fireEvent.click(screen.getByRole('radio', { name: 'Night' }));
		expect(onPreferencesChange).toHaveBeenLastCalledWith(expect.objectContaining({ pdfTheme: 'night' }));
	});

	it('toggles the contents and marks panels', async () => {
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([]);
		await open();
		expect(screen.getByRole('complementary', { name: 'Contents panel' }).className).not.toContain('hidden');
		fireEvent.click(screen.getByRole('button', { name: 'Contents panel' }));
		expect(screen.getByRole('complementary', { name: 'Contents panel', hidden: true }).className).toContain('hidden');
		expect(screen.getByRole('tab', { name: /^Marks/ })).toBeTruthy();
	});

	it('explains corrupt extracted quotes without changing the saved mark or its note', async () => {
		const saved = { ...mark('broken', 2), quote: 'HUD\u0003GR', content: 'My own note' };
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([saved]);
		await open();
		expect(await screen.findByText(/The selected text could not be extracted reliably/)).toBeTruthy();
		expect(screen.queryByText(saved.quote)).toBeNull();
		expect((screen.getByRole('textbox', { name: 'Note for the mark on page 2' }) as HTMLTextAreaElement).value).toBe('My own note');
		expect(saved.quote).toBe('HUD\u0003GR');
	});

	it('searches the text of every page and steps between the pages that match', async () => {
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([]);
		await open();
		const field = screen.getByRole('searchbox', { name: 'Search in the document' });
		fireEvent.change(field, { target: { value: 'OWL' } });
		fireEvent.submit(field);
		expect(await screen.findByText('Found on 1 page: now on page 3.')).toBeTruthy();
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('3');
		fireEvent.change(field, { target: { value: 'dragon' } });
		fireEvent.submit(field);
		expect(await screen.findByText('Nothing found for “dragon”.')).toBeTruthy();
	});

	it('edits the note on a mark when the field loses focus, and changes its colour', async () => {
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([mark('a1', 2)]);
		const update = vi.spyOn(transport, 'updatePdfAnnotation').mockResolvedValue(mark('a1', 2));
		await open();
		const field = await screen.findByRole('textbox', { name: 'Note for the mark on page 2' });
		fireEvent.change(field, { target: { value: 'revisit this' } });
		fireEvent.blur(field);
		await waitFor(() => expect(update).toHaveBeenCalledWith('a1', { content: 'revisit this' }));
		fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Color of the mark on page 2' })).getByRole('radio', { name: 'Pink' }));
		await waitFor(() => expect(update).toHaveBeenCalledWith('a1', { color: 'pink' }));
	});

	it('keeps typed mark note text when saving fails', async () => {
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([{ ...mark('a1', 2), content: 'old note' }]);
		const update = vi.spyOn(transport, 'updatePdfAnnotation').mockRejectedValue(new Error('401 unauthorized'));
		await open();
		const field = await screen.findByRole('textbox', { name: 'Note for the mark on page 2' }) as HTMLTextAreaElement;
		fireEvent.change(field, { target: { value: 'new unsaved note' } });
		fireEvent.blur(field);
		await waitFor(() => expect(update).toHaveBeenCalledWith('a1', { content: 'new unsaved note' }));
		expect(await screen.findByRole('alert')).toBeTruthy();
		expect(field.value).toBe('new unsaved note');
		expect(studyDrafts.get().values['mark-edit:a1']).toEqual({ text: 'new unsaved note' });
	});

	it('clears a mark note draft when a save succeeds after unmount or after another mutation starts', async () => {
		let resolveNote!: (value: PdfAnnotation) => void;
		const saved = mark('a1', 2);
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([saved]);
		const update = vi.spyOn(transport, 'updatePdfAnnotation')
			.mockImplementationOnce(() => new Promise<PdfAnnotation>((resolve) => { resolveNote = resolve; }))
			.mockResolvedValue({ ...saved, color: 'pink' });

		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		client.setQueryData(keys.session, { user: admin, error: '' });
		const view = render(<QueryClientProvider client={client}><PdfReader file={file} courseId="c" initialPage={null} onPage={vi.fn()} preferences={createDefaultPlayerPreferences()} onPreferencesChange={vi.fn()} /></QueryClientProvider>);
		await screen.findByText('of 5');
		const field = await screen.findByRole('textbox', { name: 'Note for the mark on page 2' });
		fireEvent.change(field, { target: { value: 'saved before leaving' } });
		fireEvent.blur(field);
		await waitFor(() => expect(update).toHaveBeenCalledWith('a1', { content: 'saved before leaving' }));

		// Trigger a second mutation (colour change) and unmount before the note save replies.
		fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Color of the mark on page 2' })).getByRole('radio', { name: 'Pink' }));
		await waitFor(() => expect(update).toHaveBeenCalledWith('a1', { color: 'pink' }));
		view.unmount();
		expect(studyDrafts.get().values['mark-edit:a1']).toEqual({ text: 'saved before leaving' });

		resolveNote({ ...saved, content: 'saved before leaving' });
		await waitFor(() => expect(studyDrafts.get().values['mark-edit:a1']).toBeUndefined());
	});

	it('shows only the marks of the current page when asked', async () => {
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([mark('a1', 4), mark('a2', 2)]);
		await open();
		await screen.findByText('quote a1');
		fireEvent.click(screen.getByRole('button', { name: /^This page/ }));
		expect(await screen.findByText('No marks on this page.')).toBeTruthy();
		expect(screen.queryByText('quote a1')).toBeNull();
	});

	it('asks for the text of a note before saving it, then keeps it out of the PDF', async () => {
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([]);
		const create = vi.spyOn(transport, 'createPdfAnnotation').mockResolvedValue({ ...mark('n1', 1), kind: 'note', content: 'why?' });
		const box = { left: 10, top: 10, width: 100, height: 10 } as DOMRect;
		const range = { collapsed: false, commonAncestorContainer: null, getClientRects: () => [box], toString: () => 'some text' };
		await open();
		const layer = document.querySelector('.pdf-text-layer') as HTMLElement;
		const selection = { rangeCount: 1, getRangeAt: () => ({ ...range, commonAncestorContainer: layer }), removeAllRanges: vi.fn() };
		vi.spyOn(window, 'getSelection').mockReturnValue(selection as unknown as Selection);
		vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 600, height: 800 } as DOMRect);
		document.dispatchEvent(new Event('selectionchange'));
		fireEvent.click(await screen.findByRole('button', { name: 'Add note' }));
		const save = screen.getByRole('button', { name: 'Save note' }) as HTMLButtonElement;
		expect(save.disabled).toBe(true);
		fireEvent.change(screen.getByLabelText('Note for page 1'), { target: { value: ' why? ' } });
		fireEvent.click(save);
		await waitFor(() => expect(create).toHaveBeenCalledWith('reading', expect.objectContaining({ kind: 'note', content: 'why?', quote: 'some text', page: 1 })));
	});

	it('starts Contents and Marks closed on phones, scrolls opened panels into view, and guides Highlight without selection', async () => {
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([]);
		const origMatchMedia = window.matchMedia;
		window.matchMedia = vi.fn().mockImplementation((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			addListener: vi.fn(),
			removeListener: vi.fn(),
			dispatchEvent: vi.fn()
		}));
		const scrollIntoView = vi.fn();
		Element.prototype.scrollIntoView = scrollIntoView;
		const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1; });
		try {
			await open({ leftOpen: true, rightOpen: true });
			const mobileBar = screen.getByRole('toolbar', { name: 'Mobile reader actions' });
			const contentsBtn = within(mobileBar).getByRole('button', { name: 'Contents' });
			const marksBtn = within(mobileBar).getByRole('button', { name: 'Marks' });
			const highlightBtn = within(mobileBar).getByRole('button', { name: 'Highlight' });

			expect(contentsBtn.getAttribute('aria-pressed')).toBe('false');
			expect(marksBtn.getAttribute('aria-pressed')).toBe('false');
			expect(screen.getByRole('complementary', { name: 'Contents panel', hidden: true }).className).toContain('hidden');
			expect(screen.getByRole('complementary', { name: 'Marks panel', hidden: true }).className).toContain('hidden');

			fireEvent.click(contentsBtn);
			expect(contentsBtn.getAttribute('aria-pressed')).toBe('true');
			expect(screen.getByRole('complementary', { name: 'Contents panel' }).className).not.toContain('hidden');
			expect(scrollIntoView).toHaveBeenCalledTimes(1);

			fireEvent.click(marksBtn);
			expect(marksBtn.getAttribute('aria-pressed')).toBe('true');
			expect(screen.getByRole('complementary', { name: 'Marks panel' }).className).not.toContain('hidden');
			expect(scrollIntoView).toHaveBeenCalledTimes(2);

			fireEvent.click(highlightBtn);
			expect(await screen.findByText('Select text in the PDF first to mark it.')).toBeTruthy();
		} finally {
			raf.mockRestore();
			window.matchMedia = origMatchMedia;
		}
	});

	it('offers a return pill after jumping more than one page and hides it after use or reading two pages on', async () => {
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([]);
		await open();
		const reader = screen.getByRole('group', { name: 'PDF page' });

		// Stepping one page does not show a return pill.
		fireEvent.keyDown(reader, { key: 'j' });
		expect(screen.queryByRole('button', { name: /Back to page/ })).toBeNull();

		// Jumping more than one page offers to return, and clicking it goes back and clears the pill.
		fireEvent.keyDown(reader, { key: 'End' });
		const back = screen.getByRole('button', { name: 'Back to page 2' });
		fireEvent.click(back);
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('2');
		expect(screen.queryByRole('button', { name: /Back to page/ })).toBeNull();

		// Reading 2 pages on after a jump also clears the pill.
		fireEvent.change(screen.getByLabelText('Page'), { target: { value: '3' } });
		// From 2 to 3 is 1 page; jump from 1 to 3 instead.
		fireEvent.keyDown(reader, { key: 'Home' });
		expect(screen.getByRole('button', { name: 'Back to page 3' })).toBeTruthy();
		fireEvent.keyDown(reader, { key: 'j' }); // page 2: 1 page on, still visible
		expect(screen.getByRole('button', { name: 'Back to page 3' })).toBeTruthy();
		fireEvent.keyDown(reader, { key: 'j' }); // page 3: 2 pages on, gone
		expect(screen.queryByRole('button', { name: /Back to page/ })).toBeNull();
	});

	it('shows No matches when search finds nothing', async () => {
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([]);
		await open();
		const field = screen.getByRole('searchbox', { name: 'Search in the document' });
		fireEvent.change(field, { target: { value: 'dragon' } });
		fireEvent.submit(field);
		expect(await screen.findByText('No matches')).toBeTruthy();
	});

	it('recovers from a failed PDF load with EmptyState, Retry, Original file, and keeps Course contents usable', async () => {
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([]);
		const pdfjs = await import('pdfjs-dist');
		const getDoc = vi.spyOn(pdfjs, 'getDocument');
		getDoc.mockImplementationOnce(() => ({ promise: Promise.reject(new Error('corrupt')), destroy: async () => undefined }) as never);

		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		client.setQueryData(keys.session, { user: admin, error: '' });
		render(
			<QueryClientProvider client={client}>
				<PdfReader
					file={file}
					courseId="c"
					initialPage={4}
					onPage={vi.fn()}
					preferences={createDefaultPlayerPreferences()}
					onPreferencesChange={vi.fn()}
					course={<div>Course outline entry</div>}
				/>
			</QueryClientProvider>
		);

		expect(await screen.findByRole('heading', { name: 'This PDF did not open' })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Open the original file' })).toBeTruthy();
		expect(screen.getByText('Course outline entry')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('of 5')).toBeTruthy();
	});
});
