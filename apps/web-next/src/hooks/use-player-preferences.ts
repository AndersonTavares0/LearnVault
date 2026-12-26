import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { safeStorage } from '@/app/preferences';
import { clampSpeed } from '@/lib/player';
import {
	normalizeSubtitleLanguage,
	PLAYBACK_PREFERENCES_KEY,
	playerPreferencesScope,
	readPlayerPreferences,
	writePlayerPreferences,
	type PlayerPreferences
} from '@/lib/player-preferences';
import { createStore } from '@/lib/store';
import { transport, transportKind, type PlaybackPreferences } from '@/lib/transport';

/** The last save, for the other readers on screen: each one writes the whole object, so none may hold an old copy. */
const lastSave = createStore<{ scope: string | null; preferences: PlayerPreferences } | null>(null);
/** The server missed the last change, so the next save sends it again. */
let unsent = false;

/**
 * Speed, volume, subtitles, reading size, auto-advance and per-lesson choices. `save` takes the whole object:
 * `save({ ...preferences, volume: 0.6 })`.
 *
 * The server keeps the user's speed and subtitle language across devices; everything else stays in this
 * browser, whose copy is also the offline fallback. The desktop build has no account, so it
 * keeps everything in its webview storage.
 */
export function usePlayerPreferences(userId: string | null | undefined) {
	const scope = playerPreferencesScope(transportKind, userId);
	const [stored, setStored] = useState(() => readPlayerPreferences(safeStorage(), scope));
	const client = useQueryClient();
	useEffect(() => lastSave.subscribe(() => {
		const saved = lastSave.get();
		if (saved?.scope === scope) setStored(saved.preferences);
	}), [scope]);
	const remote = useQuery({
		queryKey: PLAYBACK_PREFERENCES_KEY,
		enabled: Boolean(transport.getPlaybackPreferences),
		queryFn: () => transport.getPlaybackPreferences!(),
		staleTime: Infinity,
		retry: false
	});

	const preferences = useMemo<PlayerPreferences>(() => {
		const saved = remote.data;
		if (!saved) return stored;
		return {
			...stored,
			videoSpeed: clampSpeed(saved.videoSpeed),
			audioSpeed: clampSpeed(saved.audioSpeed),
			subtitleLanguage: normalizeSubtitleLanguage(saved.subtitleLanguage)
		};
	}, [stored, remote.data]);

	const save = useCallback(
		(next: PlayerPreferences) => {
			writePlayerPreferences(safeStorage(), scope, next);
			lastSave.set({ scope, preferences: next });
			const { videoSpeed, audioSpeed, subtitleLanguage } = next;
			const changed = videoSpeed !== preferences.videoSpeed || audioSpeed !== preferences.audioSpeed || subtitleLanguage !== preferences.subtitleLanguage;
			// A change of volume must not send speeds the server may not have answered yet.
			if (!transport.savePlaybackPreferences || !(changed || unsent)) return;
			// The next lesson reads this cache, and an answer still on its way would bring the old values back.
			void client.cancelQueries({ queryKey: PLAYBACK_PREFERENCES_KEY });
			client.setQueryData<PlaybackPreferences>(PLAYBACK_PREFERENCES_KEY, { videoSpeed, audioSpeed, subtitleLanguage });
			unsent = false;
			// A failed write keeps the local value; the next change tries again.
			transport.savePlaybackPreferences({ videoSpeed, audioSpeed, subtitleLanguage }).catch(() => { unsent = true; });
		},
		[scope, client, preferences]
	);
	return [preferences, save] as const;
}
