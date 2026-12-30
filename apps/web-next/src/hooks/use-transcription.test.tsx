import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keys } from '@/app/data';
import type { Transcription } from '@/lib/transcription';
import { transcriptionKey, useTranscription } from './use-transcription';

const status: Transcription = { available: true, canGenerate: true, languages: ['auto'], track: null, job: null, lastError: null };
const track = { language: 'pt', createdAt: 100, url: '/api/media/m1/transcription.vtt' };

function setup(mediaId: string | null) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	client.setQueryData(keys.search, { notes: [], courses: [], lessons: [] });
	const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
	return { client, ...renderHook(() => useTranscription(mediaId), { wrapper }) };
}

function stubStatus(value: Transcription) {
	const fetchMock = vi.fn().mockResolvedValue(Response.json({
		available: value.available,
		can_generate: value.canGenerate,
		languages: value.languages,
		track: value.track ? { language: value.track.language, created_at: value.track.createdAt, url: value.track.url } : null,
		job: value.job ? { percent: value.job.percent, can_cancel: value.job.canCancel } : null,
		last_error: value.lastError
	}));
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('useTranscription', () => {
	it('does not request status where transcription does not apply', () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const { result } = setup(null);
		expect(result.current.fetchStatus).toBe('idle');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('reads the status and refreshes search when a track appears', async () => {
		const fetchMock = stubStatus(status);
		const { client, result } = setup('m1');
		await waitFor(() => expect(result.current.data).toEqual(status));
		expect(fetchMock.mock.calls[0][0]).toBe('/api/media/m1/transcription');
		expect(client.getQueryState(keys.search)?.isInvalidated ?? false).toBe(false);

		act(() => { client.setQueryData<Transcription>(transcriptionKey('m1'), { ...status, track }); });
		await waitFor(() => expect(client.getQueryState(keys.search)?.isInvalidated).toBe(true));
	});

	it('refreshes search when a track disappears', async () => {
		stubStatus({ ...status, track });
		const { client, result } = setup('m1');
		await waitFor(() => expect(result.current.data?.track).toEqual(track));
		act(() => { client.setQueryData<Transcription>(transcriptionKey('m1'), status); });
		await waitFor(() => expect(client.getQueryState(keys.search)?.isInvalidated).toBe(true));
	});
});
