import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '@/lib/i18n';
import { transport, type FileEntry } from '@/lib/transport';
import { Transcript } from './transcript';

const file: FileEntry = { name: 'aula.pt-BR.vtt', path: 'c/aula.pt-BR.vtt', size: 1, kind: 'subtitle', mediaId: 'sub-1' };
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
		fireEvent.click(within(rows[2]).getByRole('button', { name: 'Play from 0:07' }));
		expect(onSeek).toHaveBeenCalledWith(7);
	});

	it('searches the cues and counts the matches', async () => {
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode(vtt), total: vtt.length });
		show();
		fireEvent.change(await screen.findByRole('searchbox', { name: 'Search the transcript' }), { target: { value: 'borrow' } });
		expect(screen.getByText('1 of 2')).toBeTruthy();
		expect(document.querySelectorAll('mark')).toHaveLength(2);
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
});
