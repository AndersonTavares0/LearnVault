import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { keys } from '@/app/data';
import { readTranscription, type Transcription } from '@/lib/transcription';

export const transcriptionKey = (mediaId: string | null) => ['transcription', mediaId] as const;

/** Transcription status of one lesson's media; pass `null` where it does not apply (remote course, no available media). */
export function useTranscription(mediaId: string | null) {
	const client = useQueryClient();
	const status = useQuery({
		queryKey: transcriptionKey(mediaId),
		enabled: __LEARNVAULT_TRANSPORT__ !== 'desktop' && Boolean(mediaId),
		staleTime: 0,
		queryFn: async ({ signal }): Promise<Transcription | null> => {
			if (__LEARNVAULT_TRANSPORT__ === 'desktop') return null;
			return readTranscription(mediaId!, signal);
		},
		// Only a running job changes by itself. React Query holds the interval while the page is hidden.
		refetchInterval: (query) => (query.state.data?.job ? 2000 : false)
	});
	// A track that appeared, was replaced or was deleted changes what global search finds.
	const stamp = status.data ? status.data.track?.createdAt ?? null : undefined;
	const seen = useRef<{ mediaId: string; stamp: number | null } | null>(null);
	useEffect(() => {
		if (!mediaId || stamp === undefined) return;
		if (seen.current?.mediaId === mediaId && seen.current.stamp !== stamp) void client.invalidateQueries({ queryKey: keys.search });
		seen.current = { mediaId, stamp };
	}, [client, mediaId, stamp]);
	return status;
}
