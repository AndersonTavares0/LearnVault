import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keys } from '@/app/data';
import { setLocale } from '@/lib/i18n';
import { transport, type FileEntry } from '@/lib/transport';
import { admin } from '@/test/render-app';
import { Materials } from './materials';

const file = (path: string): FileEntry => ({ path, name: path.split('/').pop()!, size: 1, kind: 'material', availability: 'available', mediaId: path });

describe('Materials', () => {
	afterEach(() => {
		setLocale('en');
		cleanup();
		vi.restoreAllMocks();
	});
	const files = [file('C/01 Intro/Descrição.html'), file('C/01 Intro/guide.pdf'), file('C/02 Loops/Descrição.html'), file('C/02 Loops/poster.jpg'), file('C/02 Loops/code.zip')];

	it('groups by folder, hides minor files by default and reveals them on request', () => {
		render(<Materials files={files} courseId="c" />);
		expect(screen.getByText('Intro')).toBeTruthy();
		expect(screen.getByText('Loops')).toBeTruthy();
		expect(screen.queryByText('poster')).toBeNull();
		expect(screen.queryByText('Descrição')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: /Show all files \(3 minor hidden\)/ }));
		expect(screen.getAllByText('Descrição')).toHaveLength(2);
		expect(within(screen.getAllByRole('list')[1]).getByText('poster')).toBeTruthy();
	});

	it('treats subtitle tracks as minor, formats singular/plural counts, and omits redundant top border on a single unlabelled folder', () => {
		const single = [file('C/slides.pdf'), file('C/lesson.vtt'), file('C/lesson.srt')];
		render(<Materials files={single} courseId="c" />);
		expect(screen.getByRole('status').textContent).toBe('1 file in 1 folder');
		expect(screen.queryByText('lesson')).toBeNull();
		expect(screen.getByRole('list').className).not.toContain('border-t');
		fireEvent.click(screen.getByRole('button', { name: /Show all files \(2 minor hidden\)/ }));
		expect(screen.getByRole('status').textContent).toBe('3 files in 1 folder');
		expect(screen.getAllByText('lesson')).toHaveLength(2);

		cleanup();
		setLocale('pt-BR');
		render(<Materials files={[file('C/slides.pdf')]} courseId="c" />);
		expect(screen.getByRole('status').textContent).toBe('1 arquivo em 1 pasta');
		cleanup();
		render(<Materials files={[file('C/a.pdf'), file('C/b.pdf')]} courseId="c" />);
		expect(screen.getByRole('status').textContent).toBe('2 arquivos em 1 pasta');
	});

	it('shows a quiet Anki import hint beside .apkg and .colpkg materials', () => {
		render(<Materials files={[file('C/vocab.apkg'), file('C/backup.colpkg')]} courseId="c" />);
		expect(screen.getAllByText('Anki deck')).toHaveLength(2);
		expect(screen.getAllByText('Open in Anki; import text decks (.txt/.tsv) in Review')).toHaveLength(2);

		cleanup();
		setLocale('pt-BR');
		render(<Materials files={[file('C/vocab.apkg')]} courseId="c" />);
		expect(screen.getByText('Baralho Anki')).toBeTruthy();
		expect(screen.getByText('Abra no Anki; importe baralhos em texto (.txt/.tsv) em Revisão')).toBeTruthy();
	});

	it('offers Open for Markdown and text materials and opens them in TextReader', async () => {
		const md = '# Summary\nRead this note.';
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode(md), total: md.length });
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		client.setQueryData(keys.session, { user: admin, error: '' });
		render(
			<QueryClientProvider client={client}>
				<Materials files={[file('C/summary.md'), file('C/notes.txt')]} courseId="c" />
			</QueryClientProvider>
		);

		expect(screen.getByRole('button', { name: 'Open summary.md' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Open notes.txt' })).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Open summary.md' }));
		const dialog = await screen.findByRole('dialog', { name: 'summary.md' });
		expect(await within(dialog).findByRole('heading', { level: 2, name: 'Summary' })).toBeTruthy();
		expect(within(dialog).getByText('Read this note.')).toBeTruthy();
	});
});
