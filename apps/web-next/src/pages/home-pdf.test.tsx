import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakePdfjs } from '@/test/fake-pdfjs';
import { transport, type Catalog, type CatalogNode, type FileEntry } from '@/lib/transport';
import { renderApp } from '@/test/render-app';

vi.mock('pdfjs-dist', () => fakePdfjs(5));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/worker.js' }));

const pdf: FileEntry = { name: 'reading.pdf', path: 'c/reading.pdf', size: 1_258_291, mediaId: 'reading', kind: 'material', availability: 'available' };
const reading: CatalogNode = { title: 'Reading', path: 'c/Reading', role: 'lesson', files: [], looseFiles: [pdf], children: [] };
const catalog: Catalog = { complete: true, looseFiles: [], nodes: [{ title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [], children: [reading] }] };

beforeEach(() => {
	localStorage.clear();
	vi.spyOn(transport, 'listNotes').mockResolvedValue([]);
	vi.spyOn(transport, 'listBookmarks').mockResolvedValue([]);
	vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
	vi.spyOn(transport, 'rewardSummary').mockRejectedValue(new Error('not needed'));
	vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([]);
	vi.spyOn(transport, 'studyProgress').mockResolvedValue({ mediaId: 'reading', positionSeconds: 3, completed: false, updatedAt: 1, recorded: true });
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('Library PDF resume', () => {
	it('opens a lesson with a loose PDF at its saved page from Continue learning', async () => {
		renderApp('/', {
			catalog,
			recent: [{ mediaId: 'reading', positionSeconds: 3, completed: false, updatedAt: 1, recorded: true }]
		});

		const resume = await screen.findByRole('region', { name: 'Continue learning' });
		expect(within(resume).getByRole('heading', { name: 'Reading' })).toBeTruthy();
		expect(within(resume).getByText('You stopped on page 3.')).toBeTruthy();
		fireEvent.click(within(resume).getByRole('link', { name: 'Resume on page 3' }));

		expect((await screen.findByLabelText('Page') as HTMLInputElement).value).toBe('3');
	});
});
