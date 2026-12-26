import { StrictMode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keys } from '@/app/data';
import { TextReader } from '@/components/player/text-reader';
import { createDefaultPlayerPreferences, lessonPreferenceKey, playerPreferencesScope, readPlayerPreferences, writePlayerPreferences } from '@/lib/player-preferences';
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
		expect(screen.getByText(/\[Bad\]\(javascript:alert\(1\)\)/)).toBeTruthy();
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
		expect(screen.getByRole('article').parentElement?.className).toContain('[--panel:#EFE6D5]');
		expect(screen.getByRole('article').parentElement?.className).toContain('overflow-clip');

		fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Night' }));
		expect(screen.getByRole('article').parentElement?.className).toContain('[--panel:#26282B]');
	});

	it('keeps Back at 45% when restore fires a scroll event, and tracks a scrollable ancestor', async () => {
		const scope = playerPreferencesScope(transportKind, admin.userId);
		const prefs = createDefaultPlayerPreferences();
		prefs.lessons[lessonPreferenceKey('c', mdFile.path)] = { textPercent: 45 };
		writePlayerPreferences(localStorage, scope, prefs);

		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode('Long text'), total: 9 });
		const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { queueMicrotask(() => cb(performance.now())); return 1; });
		const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
		const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
		Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { value: 2000, configurable: true });
		Object.defineProperty(HTMLElement.prototype, 'clientHeight', { value: 1000, configurable: true });
		try {
			const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
			client.setQueryData(keys.session, { user: admin, error: '' });
			render(
				<StrictMode>
					<QueryClientProvider client={client}>
						<div data-testid="scroller" style={{ overflowY: 'auto' }}>
							<TextReader file={mdFile} courseId="c" mediaId={mdFile.mediaId ?? null} />
						</div>
					</QueryClientProvider>
				</StrictMode>
			);
			await screen.findByText('Long text');
			const scroller = screen.getByTestId('scroller');
			const article = screen.getByRole('article');
			scroller.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
			article.getBoundingClientRect = () => ({ top: -scroller.scrollTop } as DOMRect);

			// Restore writes scrollTop = 450 and a scroll event fires immediately after.
			await waitFor(() => expect(scroller.scrollTop).toBe(450));
			fireEvent.scroll(scroller);
			expect(screen.getByText('Back at 45%')).toBeTruthy();

			// A real user scroll away from 450px updates percentage and dismisses the pill.
			scroller.scrollTop = 700;
			fireEvent.scroll(scroller);
			expect(await screen.findByText('70% read')).toBeTruthy();
			expect(screen.queryByText('Back at 45%')).toBeNull();
		} finally {
			raf.mockRestore();
			if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeight);
			else delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight;
			if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
			else delete (HTMLElement.prototype as { clientHeight?: unknown }).clientHeight;
		}
	});

	it('never jumps on the first read after saving and flushes a pending save on unmount', async () => {
		const scope = playerPreferencesScope(transportKind, admin.userId);
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode('Long text'), total: 9 });
		const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { queueMicrotask(() => cb(performance.now())); return 1; });
		const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
		const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
		Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { value: 2000, configurable: true });
		Object.defineProperty(HTMLElement.prototype, 'clientHeight', { value: 1000, configurable: true });
		try {
			const view = renderReader(mdFile);
			await screen.findByText('Long text');
			const article = screen.getByRole('article');
			article.style.overflowY = 'auto';

			article.scrollTop = 234;
			fireEvent.scroll(article);
			expect(await screen.findByText('23% read')).toBeTruthy();
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(article.scrollTop).toBe(234);
			article.scrollTop = 416;
			fireEvent.scroll(article);
			expect(await screen.findByText('42% read')).toBeTruthy();
			// Unmount before the 350ms debounce fires: pending percent must still be saved.
			view.unmount();
			const saved = readPlayerPreferences(localStorage, scope);
			expect(saved.lessons[lessonPreferenceKey('c', mdFile.path)]?.textPercent).toBe(42);
		} finally {
			raf.mockRestore();
			if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeight);
			else delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight;
			if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
			else delete (HTMLElement.prototype as { clientHeight?: unknown }).clientHeight;
		}
	});

	it('shows 100% read when the whole text fits without scrolling', async () => {
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode('Short text'), total: 10 });
		const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { queueMicrotask(() => cb(performance.now())); return 1; });
		const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
		const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
		Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { value: 200, configurable: true });
		Object.defineProperty(HTMLElement.prototype, 'clientHeight', { value: 500, configurable: true });
		try {
			renderReader(mdFile);
			await screen.findByText('Short text');
			expect(await screen.findByText('100% read')).toBeTruthy();
		} finally {
			raf.mockRestore();
			if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeight);
			else delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight;
			if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
			else delete (HTMLElement.prototype as { clientHeight?: unknown }).clientHeight;
		}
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

	it('carries the reading position over when crossing the 640px breakpoint', async () => {
		const scope = playerPreferencesScope(transportKind, admin.userId);
		const prefs = createDefaultPlayerPreferences();
		prefs.lessons[lessonPreferenceKey('c', mdFile.path)] = { textPercent: 45 };
		writePlayerPreferences(localStorage, scope, prefs);

		const listeners = new Set<() => void>();
		const origMatchMedia = window.matchMedia;
		window.matchMedia = vi.fn().mockImplementation((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addEventListener: (_event: string, cb: () => void) => { listeners.add(cb); },
			removeEventListener: (_event: string, cb: () => void) => { listeners.delete(cb); },
			addListener: vi.fn(),
			removeListener: vi.fn(),
			dispatchEvent: vi.fn()
		}));
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode('Long text'), total: 9 });
		const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { queueMicrotask(() => cb(performance.now())); return 1; });
		const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
		const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
		Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { value: 2000, configurable: true });
		Object.defineProperty(HTMLElement.prototype, 'clientHeight', { value: 1000, configurable: true });
		try {
			const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
			client.setQueryData(keys.session, { user: admin, error: '' });
			render(
				<QueryClientProvider client={client}>
					<div data-testid="scroller" style={{ overflowY: 'auto' }}>
						<TextReader file={mdFile} courseId="c" mediaId={mdFile.mediaId ?? null} />
					</div>
				</QueryClientProvider>
			);
			await screen.findByText('Long text');
			const scroller = screen.getByTestId('scroller');
			const article = screen.getByRole('article');
			scroller.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
			article.getBoundingClientRect = () => ({ top: -scroller.scrollTop } as DOMRect);
			await waitFor(() => expect(scroller.scrollTop).toBe(450));

			// Switch to desktop scroller (<article>) across the 640px breakpoint.
			article.style.overflowY = 'auto';
			article.scrollTop = 0;
			listeners.forEach((cb) => cb());
			await waitFor(() => expect(article.scrollTop).toBe(450));
			fireEvent.scroll(article);
			expect(screen.getByText('Back at 45%')).toBeTruthy();
		} finally {
			raf.mockRestore();
			window.matchMedia = origMatchMedia;
			if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeight);
			else delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight;
			if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
			else delete (HTMLElement.prototype as { clientHeight?: unknown }).clientHeight;
		}
	});
});
