import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { studyDrafts } from '@/components/player/study-drafts';
import { clearProgressOutbox, progressOutboxKey } from '@/lib/progress-outbox';
import { fakePdfjs } from '@/test/fake-pdfjs';
import { transport, type Catalog, type CatalogNode, type FileEntry, type StudyProgress } from '@/lib/transport';
import { renderApp } from '@/test/render-app';

vi.mock('pdfjs-dist', () => fakePdfjs(5));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/worker.js' }));

const pdf: FileEntry = { name: 'reading.pdf', path: 'c/reading.pdf', size: 1_258_291, mediaId: 'reading', kind: 'material', availability: 'available' };
const video: FileEntry = { name: 'one.mp4', path: 'c/one.mp4', size: 1, mediaId: 'one', kind: 'media', availability: 'available' };
const lesson = (title: string, files: FileEntry[]): CatalogNode => ({ title, path: `c/${title}`, role: 'lesson', files, looseFiles: [], children: [] });
const catalog: Catalog = { complete: true, looseFiles: [], nodes: [{ title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [], children: [lesson('Reading', [pdf]), lesson('Video', [video, { ...pdf, name: 'slides.pdf', path: 'c/slides.pdf', mediaId: 'slides' }])] }] };
const progress = (mediaId: string, positionSeconds = 0): StudyProgress => ({ mediaId, positionSeconds, completed: false, updatedAt: 1, recorded: positionSeconds > 0 });

beforeEach(() => {
	clearProgressOutbox();
	localStorage.clear();
	vi.spyOn(transport, 'mediaCapabilities').mockResolvedValue({ transcoding: false });
	vi.spyOn(transport, 'studyProgress').mockImplementation(async (id) => progress(id, id === 'reading' ? 3 : 0));
	vi.spyOn(transport, 'listNotes').mockResolvedValue([]);
	vi.spyOn(transport, 'listBookmarks').mockResolvedValue([]);
	vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
	vi.spyOn(transport, 'rewardSummary').mockRejectedValue(new Error('not needed'));
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('PDF lesson', () => {
	it('says it is a PDF, reads it in the page, keeps the mobile gutter and resumes on the saved page', async () => {
		renderApp('/course/c/c%2FReading', { catalog });
		expect((await screen.findByLabelText('Page') as HTMLInputElement).value).toBe('3');
		expect(await screen.findByText(/Read up to p\./)).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'More reader options' }));
		expect((await screen.findByText(/PDF document · 1.2 MB/))).toBeTruthy();
		expect(screen.getByText(/the original file is never changed/)).toBeTruthy();
		expect(screen.queryByLabelText(/Lesson player/)).toBeNull();
	});

	it('keeps cards and untimed notes while omitting video timestamps', async () => {
		renderApp('/course/c/c%2FReading', { catalog });
		await screen.findByLabelText('Page');
		expect(screen.getByRole('tab', { name: /^Cards/ })).toBeTruthy();
		expect(screen.getByRole('tab', { name: /^Notes/ })).toBeTruthy();
		fireEvent.click(screen.getByRole('tab', { name: /^Notes/ }));
		fireEvent.click(await screen.findByRole('button', { name: 'New note' }));
		expect(await screen.findByLabelText('Note text')).toBeTruthy();
		expect(screen.queryByRole('region', { name: 'Timestamps' })).toBeNull();
		fireEvent.click(screen.getByRole('tab', { name: /^Cards/ }));
		expect(await screen.findByRole('form', { name: 'New card' })).toBeTruthy();
	});

	it('turns a note into a card and shows the form', async () => {
		renderApp('/course/c/c%2FReading', { catalog });
		await screen.findByLabelText('Page');
		fireEvent.click(screen.getByRole('tab', { name: /^Notes/ }));
		fireEvent.click(await screen.findByRole('button', { name: 'New note' }));
		fireEvent.change(await screen.findByLabelText('Note text'), { target: { value: 'Key idea' } });
		fireEvent.click(screen.getByRole('button', { name: 'Make card' }));
		expect(screen.getByRole('tab', { name: /^Cards/, selected: true })).toBeTruthy();
		expect((screen.getByLabelText('Back: answer or explanation') as HTMLTextAreaElement).value).toBe('Key idea');
		studyDrafts.set({ owner: null, values: {} });
	});

	it('opens only the PDF reader\'s shortcut sheet with ?', async () => {
		renderApp('/course/c/c%2FReading', { catalog });
		await screen.findByLabelText('Page');
		fireEvent.keyDown(await screen.findByRole('group', { name: 'PDF page' }), { key: '?', shiftKey: true });
		const dialogs = await screen.findAllByRole('dialog', { name: 'Keyboard shortcuts' });
		expect(dialogs).toHaveLength(1);
		expect(dialogs[0].textContent).toContain('Next / previous page');
		expect(screen.queryByText('Play / Pause')).toBeNull();
	});

	it('keeps the player for a lesson with media and leaves its PDF as a material', async () => {
		renderApp('/course/c/c%2FVideo', { catalog });
		expect(await screen.findByLabelText('Lesson player: Video')).toBeTruthy();
		expect(screen.queryByText('PDF document')).toBeNull();
	});

	it('does not mount the PDF reader or overwrite the saved page when progress fails to load', async () => {
		vi.spyOn(transport, 'studyProgress').mockRejectedValueOnce(new Error('offline'));
		const record = vi.spyOn(transport, 'recordPosition').mockResolvedValue(progress('reading', 1));
		renderApp('/course/c/c%2FReading', { catalog });
		expect(await screen.findByText('Could not load your progress for this lesson.')).toBeTruthy();
		expect(screen.queryByLabelText('Page')).toBeNull();
		expect(record).not.toHaveBeenCalled();
	});

	it('reopens on a newer page read by another device and stays mounted on later refetches', async () => {
		const { client, router } = renderApp('/course/c/c%2FReading', { catalog });
		expect((await screen.findByLabelText('Page') as HTMLInputElement).value).toBe('3');
		await act(() => router.navigate('/settings'));

		vi.spyOn(transport, 'studyProgress').mockResolvedValue(progress('reading', 5));
		client.setQueryDefaults(['progress'], { staleTime: 0 });
		await act(() => router.navigate('/course/c/c%2FReading'));
		const pageField = await screen.findByLabelText('Page') as HTMLInputElement;
		expect(pageField.value).toBe('5');

		vi.spyOn(transport, 'studyProgress').mockReturnValue(new Promise(() => {}));
		await act(async () => { void client.refetchQueries({ queryKey: ['progress', 'reading'] }); await new Promise((r) => setTimeout(r, 20)); });
		expect(client.isFetching({ queryKey: ['progress', 'reading'] })).toBe(1);
		expect(screen.getByLabelText('Page')).toBe(pageField);
	});

	it('reopens on the cached page when the refetch fails', async () => {
		const { router } = renderApp('/course/c/c%2FReading', { catalog });
		await screen.findByLabelText('Page');
		await act(() => router.navigate('/settings'));
		vi.spyOn(transport, 'studyProgress').mockRejectedValue(new Error('offline'));
		await act(() => router.navigate('/course/c/c%2FReading'));
		expect((await screen.findByLabelText('Page') as HTMLInputElement).value).toBe('3');
	});

	it('B3: keeps the PDF reader open when opened from an outbox entry during a failed progress load and moved to page 1', async () => {
		localStorage.setItem(progressOutboxKey('http-user:u1'), JSON.stringify([{ mediaId: 'reading', positionSeconds: 3, at: 5 }]));
		vi.spyOn(transport, 'studyProgress').mockRejectedValue(new Error('offline'));
		const record = vi.spyOn(transport, 'recordPosition').mockResolvedValue(progress('reading', 1));
		renderApp('/course/c/c%2FReading', { catalog });
		const pageField = await screen.findByLabelText('Page') as HTMLInputElement;
		expect(pageField.value).toBe('3');
		fireEvent.change(pageField, { target: { value: '1' } });
		expect(await screen.findByLabelText('Page')).toBeTruthy();
		expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('1');
		expect(record).not.toHaveBeenCalled();

		// Coming back to the tab must not swap the open reader for the loading text.
		const open = screen.getByLabelText('Page');
		vi.spyOn(transport, 'studyProgress').mockReturnValue(new Promise(() => {}));
		await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise((r) => setTimeout(r, 20)); });
		expect(screen.getByLabelText('Page')).toBe(open);
	});
});
