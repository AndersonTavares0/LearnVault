import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '@/lib/i18n';
import { transport, type FileEntry } from '@/lib/transport';
import { chooseOption } from '@/test/choose-option';
import { Transcript } from './transcript';

const file: FileEntry = { name: 'aula.pt-BR.vtt', path: 'c/aula.pt-BR.vtt', size: 1, kind: 'subtitle', mediaId: 'sub-1' };
const english: FileEntry = { name: 'aula.en.vtt', path: 'c/aula.en.vtt', size: 1, kind: 'subtitle', mediaId: 'sub-2' };
const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nUma referência mutável\n\n00:00:04.000 --> 00:00:06.000\nO borrow checker entra\n\n00:00:07.000 --> 00:00:09.000\nOutro borrow aqui\n';

function show(props: Partial<Parameters<typeof Transcript>[0]> = {}) {
	const onSeek = vi.fn();
	render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Transcript file={file} courseId="c" mediaId="one.mp4" time={5} onSeek={onSeek} {...props} /></QueryClientProvider>);
	return onSeek;
}

describe('Transcript', () => {
	afterEach(() => { setLocale('en'); cleanup(); vi.restoreAllMocks(); });

	it('lists the subtitle cues, marks the one playing and seeks from its time', async () => {
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode(vtt), total: vtt.length });
		const onSeek = show();
		const list = await screen.findByRole('list', { name: 'Transcript' });
		const rows = within(list).getAllByRole('listitem');
		expect(rows.map((row) => row.textContent)).toEqual(['0:01Uma referência mutável', '0:04O borrow checker entra', '0:07Outro borrow aqui']);
		expect(rows[1].getAttribute('aria-current')).toBe('true');
		expect(rows[1].className).toContain('shadow-[inset_2px_0_0_var(--ink-blue)]');
		const timestamp = within(rows[2]).getByRole('button', { name: 'Play from 0:07' });
		expect(timestamp.className).toContain('min-w-11');
		expect(timestamp.className).toContain('touch:min-h-11');
		fireEvent.click(timestamp);
		expect(onSeek).toHaveBeenCalledWith(7);
	});

	it('searches the cues and counts the matches', async () => {
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode(vtt), total: vtt.length });
		show();
		fireEvent.change(await screen.findByRole('searchbox', { name: 'Search the transcript' }), { target: { value: 'borrow' } });
		expect(screen.getByText('1 of 2')).toBeTruthy();
		expect(document.querySelectorAll('mark')).toHaveLength(2);
		expect(document.querySelector('mark')?.className).toContain('bg-[var(--segment)]');
		expect(document.querySelector('mark')?.className).not.toContain('bg-due-soft');
		fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' });
		expect(screen.getByText('2 of 2')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Next result' }));
		expect(screen.getByText('1 of 2')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Previous result' }));
		expect(screen.getByText('2 of 2')).toBeTruthy();
		fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter', shiftKey: true });
		expect(screen.getByText('1 of 2')).toBeTruthy();
		fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'mutable' } });
		expect(screen.getByText('No match')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Next result' })).toBeNull();
	});

	it('explains when the lesson has no subtitle file', () => {
		show({ file: null });
		expect(screen.getByText(/no subtitle file/)).toBeTruthy();
	});

	it('offers another subtitle track when the lesson has more than one', async () => {
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode(vtt), total: vtt.length });
		const onSelectFile = vi.fn();
		show({ file, files: [english, file], onSelectFile });
		expect(await screen.findByRole('combobox', { name: 'Subtitle language' })).toBeTruthy();
		await chooseOption('Subtitle language', /EN · aula\.en\.vtt/);
		expect(onSelectFile).toHaveBeenCalledWith('sub-2');
	});

	it('hides the subtitle picker when there is only one track', async () => {
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode(vtt), total: vtt.length });
		show({ file, files: [file], onSelectFile: vi.fn() });
		await screen.findByRole('searchbox', { name: 'Search the transcript' });
		expect(screen.queryByRole('combobox', { name: 'Subtitle language' })).toBeNull();
	});
});
