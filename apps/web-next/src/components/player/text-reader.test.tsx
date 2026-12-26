import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keys } from '@/app/data';
import { TextReader } from '@/components/player/text-reader';
import { createDefaultPlayerPreferences, lessonPreferenceKey, playerPreferencesScope, writePlayerPreferences } from '@/lib/player-preferences';
import { transport, transportKind, type FileEntry } from '@/lib/transport';
import { admin } from '@/test/render-app';

const mdFile: FileEntry = { name: 'notes.md', path: 'c/01/notes.md', size: 120, mediaId: 'txt-1', kind: 'material', availability: 'available' };
const txtFile: FileEntry = { name: 'readme.txt', path: 'c/01/readme.txt', size: 80, mediaId: 'txt-2', kind: 'material', availability: 'available' };

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

function renderReader(file: FileEntry = mdFile) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	client.setQueryData(keys.session, { user: admin, error: '' });
	return render(
		<QueryClientProvider client={client}>
			<TextReader file={file} courseId="c" mediaId={file.mediaId ?? null} />
		</QueryClientProvider>
	);
}

describe('TextReader', () => {
	it('renders Markdown with h1 as h2, safe links, image alt text, and never emits raw HTML', async () => {
		const content = [
			'# Lesson heading',
			'A paragraph with <script>alert(1)</script> and [Safe](https://example.com) and [Bad](javascript:alert(1)) and ![Chart](chart.png).',
			'- [x] Checked item'
		].join('\n\n');
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode(content), total: content.length });

		renderReader(mdFile);

		const h2 = await screen.findByRole('heading', { level: 2, name: 'Lesson heading' });
		expect(h2).toBeTruthy();
		expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
		expect(document.querySelector('script')).toBeNull();
		expect(screen.getByText(/<script>alert\(1\)<\/script>/)).toBeTruthy();

		const safe = screen.getByRole('link', { name: 'Safe' }) as HTMLAnchorElement;
		expect(safe.href).toBe('https://example.com/');
		expect(safe.target).toBe('_blank');
		expect(safe.rel).toBe('noopener noreferrer');
		expect(screen.queryByRole('link', { name: 'Bad' })).toBeNull();
		expect(screen.getByText('Image: Chart')).toBeTruthy();
		expect(document.querySelector('img')).toBeNull();
	});

	it('renders .txt files as plain text without Markdown formatting', async () => {
		const content = '# Not a heading\n**not bold**';
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode(content), total: content.length });

		renderReader(txtFile);

		expect(await screen.findByText(/# Not a heading/)).toBeTruthy();
		expect(screen.queryByRole('heading')).toBeNull();
	});

	it('shows empty state for blank files and original file link when truncated', async () => {
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValueOnce({ bytes: new TextEncoder().encode('   \n  '), total: 5 });
		const first = renderReader(txtFile);
		expect(await screen.findByText('This file is empty.')).toBeTruthy();
		first.unmount();

		vi.spyOn(transport, 'readMediaSlice').mockResolvedValueOnce({ bytes: new TextEncoder().encode('Beginning'), total: 300_000 });
		renderReader(mdFile);
		expect(await screen.findByText('This file is long; only the beginning is shown.')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Open the original file' })).toBeTruthy();
	});

	it('changes text size and reading background through the Aa menu', async () => {
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode('Hello reader'), total: 12 });
		renderReader(mdFile);
		await screen.findByText('Hello reader');

		fireEvent.click(screen.getByRole('button', { name: 'Reading options' }));
		fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Large' }));
		expect(screen.getByText('Hello reader').closest('[style]')?.getAttribute('style')).toContain('1.1875rem');

		fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Sepia' }));
		expect(screen.getByRole('article').parentElement?.className).toContain('bg-[#FBF6EC]');
	});

	it('restores saved reading percentage without calling recordPosition and offers Start from the top', async () => {
		const scope = playerPreferencesScope(transportKind, admin.userId);
		const prefs = createDefaultPlayerPreferences();
		prefs.lessons[lessonPreferenceKey('c', mdFile.path)] = { textPercent: 45 };
		writePlayerPreferences(localStorage, scope, prefs);

		const record = vi.spyOn(transport, 'recordPosition').mockResolvedValue({ mediaId: 'txt-1', positionSeconds: 0, completed: false, updatedAt: 1, recorded: false });
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode('Long text'), total: 9 });

		renderReader(mdFile);
		expect(await screen.findByText('Back at 45%')).toBeTruthy();
		expect(record).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('button', { name: 'Start from the top' }));
		await waitFor(() => expect(screen.getByText('0% read')).toBeTruthy());
		expect(record).not.toHaveBeenCalled();
	});
});
