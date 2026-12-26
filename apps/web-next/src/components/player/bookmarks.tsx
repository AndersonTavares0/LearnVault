import { useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { QueryFailure } from '@/components/query-failure';
import { Input } from '@/components/ui/input';
import { timeChip } from '@/components/player/player-panel';
import { useBookmarkMutations, useBookmarks } from '@/app/data';
import { useStore } from '@/hooks/use-store';
import { tr } from '@/lib/i18n';
import { formatDuration } from '@/lib/player';
import { MAX_BOOKMARK_LABEL, transport, type MediaBookmark } from '@/lib/transport';
import { deleteWithUndo, pendingDeletes } from '@/lib/undo';

/** Labelled moments in one lesson. A marker seeks the player; a name is optional and Enter marks the current time. */
export function Bookmarks({ mediaId, currentTime, onSeek }: { mediaId: string; currentTime: number; onSeek: (seconds: number) => void }) {
	const client = useQueryClient();
	const bookmarks = useBookmarks(mediaId);
	const { create } = useBookmarkMutations(mediaId);
	const hidden = useStore(pendingDeletes);
	const [name, setName] = useState('');
	const at = Math.floor(currentTime);
	const save = (event: FormEvent) => {
		event.preventDefault();
		if (!create.isPending) create.mutate({ positionSeconds: at, label: name.trim() || tr(`Marker at ${formatDuration(at)}`, `Marcador em ${formatDuration(at)}`) }, { onSuccess: () => setName('') });
	};
	const removeBookmark = (bookmark: MediaBookmark) => {
		deleteWithUndo({
			ids: [bookmark.bookmarkId],
			text: tr('Timestamp deleted', 'Marcador excluído'),
			failureText: tr('Could not delete the timestamp. It is back in the list.', 'Não foi possível excluir o marcador. Ele voltou para a lista.'),
			commit: async (options) => {
				await (options?.unloading ? transport.deleteBookmark(bookmark.bookmarkId, { keepalive: true }) : transport.deleteBookmark(bookmark.bookmarkId));
				client.setQueriesData<MediaBookmark[]>({ queryKey: ['bookmarks'] }, (list) => list?.filter((item) => item.bookmarkId !== bookmark.bookmarkId));
				void client.invalidateQueries({ queryKey: ['search'] });
			}
		});
	};
	const error = create.error?.message;
	// In time order, with the one the playhead is in marked.
	const items = [...(bookmarks.data ?? [])].filter((item) => !hidden.has(item.bookmarkId)).sort((x, y) => x.positionSeconds - y.positionSeconds);
	const activeId = [...items].reverse().find((item) => item.positionSeconds <= currentTime)?.bookmarkId;

	return (
		<div className="space-y-3">
			<form onSubmit={save} className="flex gap-1.5" aria-label={tr('New timestamp', 'Novo marcador')}>
				<Input aria-label={tr('Timestamp name', 'Nome do marcador')} maxLength={MAX_BOOKMARK_LABEL} value={name} onChange={(event) => setName(event.target.value)} placeholder={tr('Name (optional)', 'Nome (opcional)')} className="min-w-0 flex-1" />
				<Button type="submit" disabled={create.isPending || bookmarks.isPending}>{tr('Mark', 'Marcar')} <span className="text-2xs">{formatDuration(at)}</span></Button>
			</form>
			{bookmarks.isRefetchError && <QueryFailure message={bookmarks.error.message} retry={() => void bookmarks.refetch()} />}
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
			{bookmarks.isPending ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('Loading timestamps…', 'Carregando marcadores…')}</p>
			) : bookmarks.isError && !bookmarks.data ? (
				<QueryFailure message={bookmarks.error.message} retry={() => void bookmarks.refetch()} />
			) : items.length === 0 ? (
				<p className="text-sm text-muted-foreground">{tr('No timestamps yet.', 'Ainda não há marcadores.')}</p>
			) : (
				<ol className="m-0 list-none p-0">
					{items.map((bookmark) => (
						<li key={bookmark.bookmarkId} className="flex min-h-11 items-center gap-2.5 border-t border-[var(--study-rule)]">
							<button type="button" onClick={() => onSeek(bookmark.positionSeconds)} aria-current={bookmark.bookmarkId === activeId ? 'location' : undefined} aria-label={tr(`Play from ${formatDuration(bookmark.positionSeconds)}: ${bookmark.label}`, `Reproduzir de ${formatDuration(bookmark.positionSeconds)}: ${bookmark.label}`)}
								className={cn('flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-md text-left text-sm focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', bookmark.bookmarkId === activeId && 'font-medium')}>
								<span className={timeChip}>{formatDuration(bookmark.positionSeconds)}</span>
								<span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{bookmark.label}</span>
							</button>
							<Button variant="ghost" size="icon-xs" className="text-muted-foreground" onClick={() => removeBookmark(bookmark)} aria-label={tr(`Delete timestamp: ${bookmark.label}`, `Excluir marcador: ${bookmark.label}`)}>
								<Trash2 />
							</Button>
						</li>
					))}
				</ol>
			)}
			<p className="text-xs text-muted-foreground">{tr('Timestamps show as ticks on the timeline and are searchable. Shortcut', 'Marcadores aparecem como traços na linha do tempo e entram na busca. Atalho')} <kbd className="rounded border border-border-strong px-1 font-mono">B</kbd>.</p>
		</div>
	);
}
