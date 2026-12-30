import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TranscriptionError, type Transcription } from '@/lib/transcription';
import { failureMessage, refusalMessage, TranscriptionPanel } from './transcription-panel';

const status: Transcription = { available: true, canGenerate: true, languages: ['auto', 'pt'], track: null, job: null, lastError: null };
const track = { language: 'pt', createdAt: 100, url: '/api/media/m1/transcription.vtt' };

function show(value: Transcription, isAdmin = false) {
	return render(<QueryClientProvider client={new QueryClient()}><TranscriptionPanel mediaId="m1" courseId="c" status={value} isAdmin={isAdmin} sidecar={null} /></QueryClientProvider>);
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('TranscriptionPanel', () => {
	it('gives every failed job its own message', () => {
		const codes = ['source_changed', 'audio_extraction_failed', 'audio_too_large', 'transcription_failed', 'output_too_large', 'no_speech', 'timed_out', 'internal_error'];
		expect(new Set(codes.map(failureMessage)).size).toBe(codes.length);
	});

	it('gives every refusal its own message and names the running lesson only when told', () => {
		const codes = ['transcription_busy', 'transcription_unavailable', 'transcription_not_permitted', 'invalid_language', 'unsupported_media', 'subtitle_exists', 'track_exists', 'track_not_found', 'media_not_found', 'csrf_failed', 'server busy', 'invalid_response'];
		const messages = codes.map((code) => refusalMessage(new TranscriptionError(code)));
		expect(new Set(messages).size).toBe(codes.length);
		expect(refusalMessage(new TranscriptionError('transcription_busy', { lessonTitle: 'Ownership', percent: 45 }))).toContain('“Ownership” (45%)');
		expect(messages[0]).toContain('another lesson');
	});

	it('keeps the controls of a finished track folded until something fails', () => {
		const { container } = show({ ...status, track }, true);
		expect(container.querySelector('details')?.open).toBe(false);
		cleanup();
		expect(show({ ...status, track, lastError: 'no_speech' }, true).container.querySelector('details')?.open).toBe(true);
		expect(screen.getByRole('alert').textContent).toContain('No speech was found');
	});

	it('shows a running job, with Cancel only for who may', () => {
		show({ ...status, canGenerate: false, job: { percent: 0, canCancel: false } });
		expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false);
		expect(screen.getByText('Extracting audio…')).toBeTruthy();
		expect(screen.queryByRole('button')).toBeNull();
	});

	it('reports a busy server and leaves Generate to try again', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'transcription_busy', running: null }, { status: 409 })));
		show(status);
		fireEvent.click(screen.getByRole('button', { name: 'Generate subtitles' }));
		expect((await screen.findByRole('alert')).textContent).toContain('one lesson at a time');
		expect(screen.getByRole('button', { name: 'Generate subtitles' })).toBeTruthy();
	});
});
