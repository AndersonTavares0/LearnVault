import { Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { QueryFailure } from '@/components/query-failure';
import { ConfirmDelete } from '@/components/confirm-delete';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useBookmarkMutations, useBookmarks } from '@/app/data';
import { tr } from '@/lib/i18n';
import { formatDuration } from '@/lib/player';
import { MAX_BOOKMARK_LABEL, type MediaBookmark } from '@/lib/transport';

/** Labelled moments in one lesson. A marker seeks the player; the list is keyboard-first. */
export function Bookmarks({ mediaId, currentTime, onSeek }: { mediaId: string; currentTime: number; onSeek: (seconds: number) => void }) {
	const bookmarks = useBookmarks(mediaId);
	const { create, remove } = useBookmarkMutations(mediaId);
	const [draft, setDraft] = useState<{ position: number; label: string } | null>(null);
	const [deleting, setDeleting] = useState<MediaBookmark | null>(null);
	const save = (event: FormEvent) => {
		event.preventDefault();
		if (draft?.label.trim() && !create.isPending) create.mutate({ positionSeconds: draft.position, label: draft.label.trim() }, { onSuccess: () => setDraft(null) });
	};
	const error = create.error?.message || remove.error?.message;
	// In time order, with the one the playhead is in marked.
	const items = [...(bookmarks.data ?? [])].sort((x, y) => x.positionSeconds - y.positionSeconds);
	const activeId = [...items].reverse().find((item) => item.positionSeconds <= currentTime)?.bookmarkId;

	return (
		<div className="space-y-4">
			{!draft && !bookmarks.isPending && !bookmarks.isError && (
				<Button variant="ghost" size="sm" className="-mx-2 text-muted-foreground" onClick={() => setDraft({ position: Math.floor(currentTime), label: '' })}>
					<Plus />{tr(`Add timestamp at ${formatDuration(currentTime)}`, `Marcar em ${formatDuration(currentTime)}`)}
				</Button>
			)}
			{draft && (
				<form onSubmit={save} className="space-y-3" aria-label={tr('New timestamp', 'Novo marcador')}>
					<div className="space-y-2">
						<Label htmlFor="bookmark-label">{tr(`Label at ${formatDuration(draft.position)}`, `Rótulo em ${formatDuration(draft.position)}`)}</Label>
						{/* eslint-disable-next-line jsx-a11y/no-autofocus -- the form opens on request */}
						<Input id="bookmark-label" autoFocus required maxLength={MAX_BOOKMARK_LABEL} value={draft.label} onChange={(event) => setDraft({ ...draft, label: event.target.value })} placeholder={tr('Key idea, example, question…', 'Ideia-chave, exemplo, pergunta…')} />
					</div>
					<div className="flex justify-end gap-2">
						<Button type="button" variant="ghost" onClick={() => setDraft(null)} disabled={create.isPending}>{tr('Cancel', 'Cancelar')}</Button>
						<Button type="submit" disabled={create.isPending || !draft.label.trim()}>{create.isPending ? tr('Saving…', 'Salvando…') : tr('Save timestamp', 'Salvar marcador')}</Button>
					</div>
				</form>
			)}
			{bookmarks.isRefetchError && <QueryFailure message={bookmarks.error.message} retry={() => void bookmarks.refetch()} />}
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
			{bookmarks.isPending ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('Loading timestamps…', 'Carregando marcadores…')}</p>
			) : bookmarks.isError && !bookmarks.data ? (
				<QueryFailure message={bookmarks.error.message} retry={() => void bookmarks.refetch()} />
			) : items.length === 0 && !draft ? (
				<p className="text-sm text-muted-foreground">{tr('No timestamps yet.', 'Ainda não há marcadores.')}</p>
			) : (
				<ul className="space-y-0.5">
					{items.map((bookmark) => (
						<li key={bookmark.bookmarkId} className="flex items-center">
							<button type="button" onClick={() => onSeek(bookmark.positionSeconds)} aria-current={bookmark.bookmarkId === activeId ? 'location' : undefined} aria-label={tr(`Play from ${formatDuration(bookmark.positionSeconds)}: ${bookmark.label}`, `Reproduzir de ${formatDuration(bookmark.positionSeconds)}: ${bookmark.label}`)}
								className={cn('flex min-h-9 min-w-0 flex-1 items-baseline gap-2 rounded-md px-3 py-2 text-left text-[13px] hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', bookmark.bookmarkId === activeId && 'bg-ink-blue-soft font-medium text-ink-blue-text hover:bg-ink-blue-soft')}>
								<span className="min-w-0 [overflow-wrap:anywhere]">{bookmark.label}</span>
								<span aria-hidden="true" className="h-px min-w-4 flex-1 border-b border-dotted border-border-strong" />
								<span className="font-mono text-xs tabular-nums">{formatDuration(bookmark.positionSeconds)}</span>
							</button>
							<Button variant="ghost" size="icon" className="size-9 text-muted-foreground" onClick={() => setDeleting(bookmark)} disabled={remove.isPending} aria-label={tr(`Delete timestamp: ${bookmark.label}`, `Excluir marcador: ${bookmark.label}`)}>
								<Trash2 />
							</Button>
						</li>
					))}
				</ul>
			)}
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
