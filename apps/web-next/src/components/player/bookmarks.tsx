import { Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { QueryFailure } from '@/components/query-failure';
import { ConfirmDelete } from '@/components/confirm-delete';
import { Input } from '@/components/ui/input';
import { useBookmarkMutations, useBookmarks } from '@/app/data';
import { tr } from '@/lib/i18n';
import { formatDuration } from '@/lib/player';
import { MAX_BOOKMARK_LABEL, type MediaBookmark } from '@/lib/transport';

/** Labelled moments in one lesson. A marker seeks the player; a name is optional and Enter marks the current time. */
export function Bookmarks({ mediaId, currentTime, onSeek }: { mediaId: string; currentTime: number; onSeek: (seconds: number) => void }) {
	const bookmarks = useBookmarks(mediaId);
	const { create, remove } = useBookmarkMutations(mediaId);
	const [name, setName] = useState('');
	const [deleting, setDeleting] = useState<MediaBookmark | null>(null);
	const at = Math.floor(currentTime);
	const save = (event: FormEvent) => {
		event.preventDefault();
		if (!create.isPending) create.mutate({ positionSeconds: at, label: name.trim() || tr(`Marker at ${formatDuration(at)}`, `Marcador em ${formatDuration(at)}`) }, { onSuccess: () => setName('') });
	};
	const error = create.error?.message || remove.error?.message;
	// In time order, with the one the playhead is in marked.
	const items = [...(bookmarks.data ?? [])].sort((x, y) => x.positionSeconds - y.positionSeconds);
	const activeId = [...items].reverse().find((item) => item.positionSeconds <= currentTime)?.bookmarkId;

	return (
		<div className="space-y-3">
			<form onSubmit={save} className="flex gap-1.5" aria-label={tr('New timestamp', 'Novo marcador')}>
				<Input aria-label={tr('Timestamp name', 'Nome do marcador')} maxLength={MAX_BOOKMARK_LABEL} value={name} onChange={(event) => setName(event.target.value)} placeholder={tr('Name (optional)', 'Nome (opcional)')} className="min-w-0 flex-1" />
				<Button type="submit" disabled={create.isPending || bookmarks.isPending}>{tr('Mark', 'Marcar')} <span className="font-mono text-[11px] tabular-nums">{formatDuration(at)}</span></Button>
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
								className={cn('flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-md text-left text-[13px] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', bookmark.bookmarkId === activeId && 'font-medium')}>
								<span className="inline-flex h-5 shrink-0 items-center rounded-[5px] bg-ink-blue-soft px-1.5 font-mono text-[11px] font-medium tabular-nums text-ink-blue-text">{formatDuration(bookmark.positionSeconds)}</span>
								<span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{bookmark.label}</span>
							</button>
							<Button variant="ghost" size="icon" className="size-11 text-muted-foreground lg:size-7" onClick={() => setDeleting(bookmark)} disabled={remove.isPending} aria-label={tr(`Delete timestamp: ${bookmark.label}`, `Excluir marcador: ${bookmark.label}`)}>
								<Trash2 />
							</Button>
						</li>
					))}
				</ol>
			)}
			<p className="text-xs text-muted-foreground">{tr('Timestamps show as ticks on the timeline and are searchable. Shortcut', 'Marcadores aparecem como traços na linha do tempo e entram na busca. Atalho')} <kbd className="rounded border border-border-strong px-1 font-mono">B</kbd>.</p>
			<ConfirmDelete
				open={deleting !== null}
				onOpenChange={(open) => !open && setDeleting(null)}
				title={tr('Delete this timestamp?', 'Excluir este marcador?')}
				description={deleting ? tr(`“${deleting.label}” is removed for good. The lesson and your progress stay as they are.`, `“${deleting.label}” será removido para sempre. A aula e o progresso continuam como estão.`) : ''}
				label={tr('Delete timestamp', 'Excluir marcador')}
				pending={remove.isPending}
				onConfirm={() => { if (deleting) remove.mutate(deleting.bookmarkId, { onSuccess: () => setDeleting(null) }); }}
			/>
		</div>
	);
}
