import type { UseQueryResult } from '@tanstack/react-query';
import { Suspense } from 'react';
import { useSession } from '@/app/data';
import { ErrorBoundary } from '@/components/error-boundary';
import { QueryFailure } from '@/components/query-failure';
import { tr } from '@/lib/i18n';
import { lazyPage } from '@/lib/lazy-page';
import type { Transcription } from '@/lib/transcription';
import type { FileEntry } from '@/lib/transport';

// The desktop app has no server to transcribe on, so its bundle does not carry the panel.
const TranscriptionPanel = __LEARNVAULT_TRANSPORT__ === 'desktop' ? null : lazyPage(() => import('./transcription-panel').then((module) => module.TranscriptionPanel));

/**
 * The transcription controls of the transcript tab. Nothing shows where the server has the feature off or the
 * account may not use it, except that an administrator can still delete an old track.
 */
export function TranscriptionSlot({ status, ...panel }: { status: UseQueryResult<Transcription | null>; mediaId: string; courseId: string; sidecar: FileEntry | null }) {
	const isAdmin = Boolean(useSession().data?.user?.isAdmin);
	const data = status.data;
	if (!TranscriptionPanel) return null;
	if (status.isError && !data) return <QueryFailure message={tr('Could not check for generated subtitles.', 'Não foi possível consultar as legendas geradas.')} retry={() => void status.refetch()} />;
	if (!data || !(data.available || (isAdmin && data.track))) return null;
	return (
		<ErrorBoundary>
			<Suspense fallback={null}>
				<TranscriptionPanel status={data} isAdmin={isAdmin} {...panel} />
			</Suspense>
		</ErrorBoundary>
	);
}
