import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transport, type PlaybackPreferences } from '@/lib/transport';
import { usePlayerPreferences } from './use-player-preferences';

const account: PlaybackPreferences = { videoSpeed: 1.5, audioSpeed: 1, subtitleLanguage: 'en' };
const setup = () => {
	const client = new QueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
	return () => renderHook(() => usePlayerPreferences('u1'), { wrapper });
};

beforeEach(() => localStorage.clear());
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('usePlayerPreferences', () => {
	it('keeps speed and subtitle language at the next lesson and never sends the old ones back', async () => {
		vi.spyOn(transport, 'getPlaybackPreferences').mockResolvedValue(account);
		const save = vi.spyOn(transport, 'savePlaybackPreferences').mockImplementation(async (next) => next);
		const open = setup();
		const first = open();
		await waitFor(() => expect(first.result.current[0].videoSpeed).toBe(1.5));
		act(() => first.result.current[1]({ ...first.result.current[0], videoSpeed: 2, subtitleLanguage: 'pt-BR' }));
		first.unmount();

		const { result } = open();
		expect(result.current[0]).toMatchObject({ videoSpeed: 2, subtitleLanguage: 'pt-BR' });
		act(() => result.current[1]({ ...result.current[0], audioSpeed: 1.25 }));
		expect(save).toHaveBeenLastCalledWith({ videoSpeed: 2, audioSpeed: 1.25, subtitleLanguage: 'pt-BR' });
	});

	it('keeps volume in this browser and leaves the speeds of the account alone', async () => {
		let answer!: (value: PlaybackPreferences) => void;
		vi.spyOn(transport, 'getPlaybackPreferences').mockReturnValue(new Promise((resolve) => { answer = resolve; }));
		const save = vi.spyOn(transport, 'savePlaybackPreferences').mockImplementation(async (next) => next);
		const { result } = setup()();
		act(() => result.current[1]({ ...result.current[0], volume: 0.4 }));
		await act(async () => answer(account));
		await waitFor(() => expect(result.current[0]).toMatchObject({ volume: 0.4, videoSpeed: 1.5 }));
		expect(save).not.toHaveBeenCalled();
	});

	it('ignores an answer that was on its way when the learner chose a speed', async () => {
		let answer!: (value: PlaybackPreferences) => void;
		vi.spyOn(transport, 'getPlaybackPreferences').mockReturnValue(new Promise((resolve) => { answer = resolve; }));
		vi.spyOn(transport, 'savePlaybackPreferences').mockImplementation(async (next) => next);
		const { result } = setup()();
		act(() => result.current[1]({ ...result.current[0], videoSpeed: 2 }));
		await act(async () => answer(account));
		expect(result.current[0].videoSpeed).toBe(2);
	});

	it('sends a speed the server missed with the next change', async () => {
		vi.spyOn(transport, 'getPlaybackPreferences').mockResolvedValue(account);
		const save = vi.spyOn(transport, 'savePlaybackPreferences').mockRejectedValueOnce(new Error('offline')).mockImplementation(async (next) => next);
		const { result } = setup()();
		await waitFor(() => expect(result.current[0].videoSpeed).toBe(1.5));
		await act(async () => result.current[1]({ ...result.current[0], videoSpeed: 2 }));
		await act(async () => result.current[1]({ ...result.current[0], muted: true }));
		expect(save).toHaveBeenCalledTimes(2);
		expect(save).toHaveBeenLastCalledWith({ videoSpeed: 2, audioSpeed: 1, subtitleLanguage: 'en' });
	});

	it('shares a save with every reader on screen', () => {
		vi.spyOn(transport, 'getPlaybackPreferences').mockResolvedValue(account);
		const open = setup();
		const player = open();
		const reader = open();
		act(() => player.result.current[1]({ ...player.result.current[0], volume: 0.4 }));
		act(() => reader.result.current[1]({ ...reader.result.current[0], textSize: 'large' }));
		expect(player.result.current[0]).toMatchObject({ volume: 0.4, textSize: 'large' });
	});
});
