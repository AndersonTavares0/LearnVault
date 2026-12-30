import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PLAYBACK_PREFERENCES_KEY, playerPreferencesKey, playerPreferencesScope } from '@/lib/player-preferences';
import { transportKind } from '@/lib/transport';
import { PlaybackSettings } from './playback';

function renderPlayback(userId = 'u1') {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
	client.setQueryData(PLAYBACK_PREFERENCES_KEY, { videoSpeed: 1, audioSpeed: 1, subtitleLanguage: '' });
	return render(
		<QueryClientProvider client={client}>
			<PlaybackSettings userId={userId} />
		</QueryClientProvider>
	);
}

const storedFor = (userId = 'u1') => {
	const scope = playerPreferencesScope(transportKind, userId);
	return JSON.parse(localStorage.getItem(playerPreferencesKey(scope!)) ?? '{}');
};

afterEach(() => {
	cleanup();
	localStorage.clear();
});

describe('PlaybackSettings', () => {
	it('saves reading background, subtitle size, auto-next, captions and speeds immediately', () => {
		renderPlayback('u1');
		fireEvent.click(within(screen.getByRole('group', { name: 'Reading background' })).getByRole('button', { name: 'Night' }));
		expect(storedFor('u1').pdfTheme).toBe('night');

		fireEvent.click(within(screen.getByRole('group', { name: 'Subtitle size' })).getByRole('button', { name: 'Large' }));
		expect(storedFor('u1').captionSize).toBe('large');

		const autoNext = screen.getByRole('switch', { name: /Play the next lesson automatically/ }) as HTMLInputElement;
		expect(autoNext.checked).toBe(false);
		fireEvent.click(autoNext);
		expect(storedFor('u1').autoNext).toBe(true);

		const pauseWhileTyping = screen.getByRole('switch', { name: /Pause playback while typing a note/ }) as HTMLInputElement;
		expect(pauseWhileTyping.checked).toBe(true);
		fireEvent.click(pauseWhileTyping);
		expect(storedFor('u1').pauseWhileTypingNote).toBe(false);

		const captions = screen.getByRole('switch', { name: /Show subtitles when there are any/ }) as HTMLInputElement;
		expect(captions.checked).toBe(true);
		fireEvent.click(captions);
		expect(storedFor('u1').captionsOn).toBe(false);

		fireEvent.click(within(screen.getByRole('group', { name: 'Video speed' })).getByRole('button', { name: '1.5×' }));
		expect(storedFor('u1').videoSpeed).toBe(1.5);

		fireEvent.click(within(screen.getByRole('group', { name: 'Audio speed' })).getByRole('button', { name: '1.25×' }));
		expect(storedFor('u1').audioSpeed).toBe(1.25);
	});
});
