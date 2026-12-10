import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, RefreshCw } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { keys } from '@/app/data';
import { Banner, bannerButton } from '@/components/banner';
import { Button, buttonVariants } from '@/components/ui/button';
import { tr } from '@/lib/i18n';
import { transport, transportKind } from '@/lib/transport';

/**
 * Background indexing is server-only and runs on its own. While it walks the library the
 * shell shows a small live progress line; a failure stays visible until the next run, so a
 * stale catalog is never silent. Only administrators can cancel it.
 */
export function IndexingIndicator({ isAdmin }: { isAdmin: boolean }) {
	const enabled = transportKind === 'http';
	const client = useQueryClient();
	const status = useQuery({
		queryKey: ['indexing'],
		enabled,
		retry: false,
		queryFn: () => transport.indexingStatus(),
		refetchInterval: (query) => (query.state.data?.status === 'running' ? 1_500 : 60_000)
	});
	const data = status.data;

	// A finished run changed the catalog: refresh every reader once, not on every poll.
	const lastFinished = useRef<number | null>(null);
	useEffect(() => {
		if (!enabled || !data || data.finishedAt === lastFinished.current) return;
		lastFinished.current = data.finishedAt;
		if (data.finishedAt === null) return;

		// The first poll can already be complete while the initial catalog request is still in flight.
		// Cancel that request in the query cache so invalidation starts a new fetch.
		if (client.getQueryData(keys.catalog) === undefined) void client.cancelQueries({ queryKey: keys.catalog });
		void client.invalidateQueries({ queryKey: keys.catalog });
	}, [client, data, enabled]);

	if (!enabled || !data || (data.status !== 'running' && data.status !== 'error')) return null;

	const progress = data.progress;
	const message = data.status === 'running'
		? tr(
			`Indexing your library… ${progress.filesSeen} files seen, ${progress.added} added, ${progress.changed} changed, ${progress.removed} removed.`,
			`Indexando sua biblioteca… ${progress.filesSeen} arquivos vistos, ${progress.added} adicionados, ${progress.changed} alterados, ${progress.removed} removidos.`
		)
		: data.lastError === 'course_unavailable'
			? tr('A course source could not be reached. Reconnect the drive or remote source.', 'Uma fonte de cursos está inacessível. Reconecte o disco ou a fonte remota.')
			: tr('The library could not finish indexing. Previously indexed lessons are still available.', 'A indexação não terminou. As aulas já indexadas continuam disponíveis.');
	const coverage = data.status === 'error' && data.coursesTotal > 0
		? tr(`${data.coursesCompleted} of ${data.coursesTotal} courses indexed.`, `${data.coursesCompleted} de ${data.coursesTotal} cursos indexados.`)
		: '';

	const running = data.status === 'running';
	const percent = running && data.coursesTotal > 0 ? Math.min(100, Math.round((data.coursesCompleted / data.coursesTotal) * 100)) : null;
	return (
		<Banner id="library-indexing-status" tabIndex={-1} tone={running ? 'plain' : 'warn'} icon={running ? RefreshCw : CircleAlert} label={tr('Library indexing', 'Indexação da biblioteca')}
			actions={<>
				{percent !== null && <span aria-hidden="true" className="mr-2 hidden h-0.5 w-40 bg-border sm:block"><i className="block h-full bg-primary" style={{ width: `${percent}%` }} /></span>}
				{isAdmin && data.status === 'error' && <Link to="/" className={buttonVariants({ variant: 'outline', className: bannerButton })}>{tr('Open library', 'Abrir biblioteca')}</Link>}
				{isAdmin && running && <Button variant="ghost" className={bannerButton} onClick={() => { void transport.cancelIndexing().then(() => status.refetch()); }}>{tr('Cancel indexing', 'Cancelar indexação')}</Button>}
			</>}>
			<span>{message} {coverage}{isAdmin && data.status === 'error' && (
				<> {tr('Use Refresh courses in the library to try again.', 'Use Atualizar cursos na biblioteca para tentar novamente.')}</>
			)}</span>
		</Banner>
	);
}
