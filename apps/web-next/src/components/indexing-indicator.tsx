import { useIsMutating, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, RefreshCw } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { keys } from '@/app/data';
import { Banner, bannerButton } from '@/components/banner';
import { formatCount } from '@/lib/catalog';
import { Button, buttonVariants } from '@/components/ui/button';
import { tr } from '@/lib/i18n';
import { IDLE_INDEXING, transport, transportKind } from '@/lib/transport';

/**
 * Background indexing is server-only and runs on its own. While it walks the library the
 * shell shows a small live progress line; a failure stays visible until the next run, so a
 * stale catalog is never silent. Only administrators can cancel it.
 */
export function IndexingIndicator({ isAdmin }: { isAdmin: boolean }) {
	const enabled = transportKind === 'http';
	const client = useQueryClient();
	const manualRescanPending = useIsMutating({ mutationKey: ['manual-rescan'] }) > 0;
	const status = useQuery({
		queryKey: ['indexing'],
		enabled,
		retry: false,
		queryFn: () => transport.indexingStatus(),
		refetchInterval: (query) => (manualRescanPending || query.state.data?.status === 'running' ? 1_500 : 60_000)
	});
	const data = status.data ?? IDLE_INDEXING;

	// A finished run changed the catalog: refresh every reader once, not on every poll.
	const lastFinished = useRef<number | null>(null);
	useEffect(() => {
		if (!enabled || data.finishedAt === lastFinished.current) return;
		lastFinished.current = data.finishedAt;
		if (data.finishedAt === null) return;

		// The first poll can already be complete while the initial catalog request is still in flight.
		// Cancel that request in the query cache so invalidation starts a new fetch.
		if (client.getQueryData(keys.catalog) === undefined) void client.cancelQueries({ queryKey: keys.catalog });
		void client.invalidateQueries({ queryKey: keys.catalog });
	}, [client, data, enabled]);

	const scanRunning = data.status === 'running';
	const failed = data.status === 'error' && !manualRescanPending;
	const running = scanRunning || manualRescanPending;
	if (!enabled || (!running && !failed)) return null;

	const progress = data.progress;
	const message = scanRunning
		? tr(
			`Indexing your library… ${formatCount(progress.filesSeen, 'file', 'files')} seen, ${progress.added} added, ${progress.changed} changed, ${progress.removed} removed.`,
			`Indexando sua biblioteca… ${formatCount(progress.filesSeen, 'arquivo visto', 'arquivos vistos')}, ${progress.added} adicionados, ${progress.changed} alterados, ${progress.removed} removidos.`
		)
		: manualRescanPending
			? tr('Refreshing your library…', 'Atualizando sua biblioteca…')
			: data.lastError === 'course_unavailable'
			? tr('A course source could not be reached. Reconnect the drive or remote source.', 'Uma fonte de cursos está inacessível. Reconecte o disco ou a fonte remota.')
			: tr('The library could not finish indexing. Previously indexed lessons are still available.', 'A indexação não terminou. As aulas já indexadas continuam disponíveis.');
	const coverage = (scanRunning || failed) && data.coursesTotal > 0
		? tr(`${data.coursesCompleted} of ${formatCount(data.coursesTotal, 'course', 'courses')} indexed.`, `${data.coursesCompleted} de ${formatCount(data.coursesTotal, 'curso indexado', 'cursos indexados')}.`)
		: '';

	const percent = scanRunning && data.coursesTotal > 0 ? Math.min(100, Math.round((data.coursesCompleted / data.coursesTotal) * 100)) : null;
	return (
		<Banner id="library-indexing-status" tabIndex={-1} tone={running ? 'plain' : 'warn'} icon={running ? RefreshCw : CircleAlert} label={tr('Library indexing', 'Indexação da biblioteca')}
			actions={<>
				{percent !== null && <span aria-hidden="true" className="mr-2 hidden h-0.5 w-40 bg-border sm:block"><i className="block h-full bg-primary" style={{ width: `${percent}%` }} /></span>}
				{isAdmin && failed && <Link to="/library" className={buttonVariants({ variant: 'outline', className: bannerButton })}>{tr('Open library', 'Abrir biblioteca')}</Link>}
				{isAdmin && scanRunning && data.cancelable && <Button variant="ghost" className={bannerButton} onClick={() => { void transport.cancelIndexing().then(() => status.refetch()); }}>{tr('Cancel indexing', 'Cancelar indexação')}</Button>}
			</>}>
			<span>{message} {coverage}{isAdmin && failed && (
				<> {tr('Use Refresh courses in the library to try again.', 'Use Atualizar cursos na biblioteca para tentar novamente.')}</>
			)}</span>
		</Banner>
	);
}
