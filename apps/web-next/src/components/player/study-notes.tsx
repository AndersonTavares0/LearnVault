import { QueryFailure } from '@/components/query-failure';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { useRef, useState, type KeyboardEvent } from 'react';
import { ConfirmDelete } from '@/components/confirm-delete';
import { Markdown } from '@/components/markdown';
import { NoteEditor } from '@/components/note-editor';
import { useDraft } from '@/components/player/study-drafts';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { getLocale, tr } from '@/lib/i18n';
import { formatDuration } from '@/lib/player';
import { transport, type StudyNote } from '@/lib/transport';

export const lessonNotesKey = (mediaId: string) => ['notes', mediaId] as const;

export function useLessonNotes(mediaId: string | null) {
	return useQuery({ queryKey: lessonNotesKey(mediaId ?? ''), enabled: Boolean(mediaId), queryFn: () => transport.listNotes(mediaId!) });
}


/** A note's text, collapsed past a few lines so one long note cannot take over the page. */
function NoteBody({ text }: { text: string }) {
	const long = text.length > 300 || text.split('\n').length > 6;
	const [open, setOpen] = useState(false);
	return (
		<div className="min-w-0">
			<Markdown text={text} className={cn('text-sm leading-relaxed', long && !open && 'max-h-36 overflow-hidden')} />
			{long && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex min-h-11 items-center text-xs font-medium text-muted-foreground hover:text-foreground">{open ? tr('Show less', 'Mostrar menos') : tr('Show more', 'Mostrar mais')}</button>}
		</div>
	);
}

type NoteDraft = { locked: number | null; content: string };
const NO_DRAFT: NoteDraft = { locked: null, content: '' };

/** Timestamped notes for one lesson; a note's time button seeks the player when playback time exists. */
export function StudyNotes({ mediaId, currentTime, onSeek, addRequest, onMakeCard, allNotesTo }: { mediaId: string; currentTime: number; onSeek?: (seconds: number) => void; addRequest: number; onMakeCard?: (note: Pick<StudyNote, 'content' | 'positionSeconds'>) => void; allNotesTo?: string }) {
	const client = useQueryClient();
	const notes = useLessonNotes(mediaId);
	// The note editor is always open, as on the board. Its time follows the player until the first keystroke pins it.
	const [draft, setDraft] = useDraft(`note:${mediaId}`, NO_DRAFT);
	const [focusDraft, setFocusDraft] = useState(0);
	const [editing, setEditing] = useDraft<{ id: string; content: string } | null>(`edit:${mediaId}`, null);
	const [deleting, setDeleting] = useState<StudyNote | null>(null);
	const [lastRequest, setLastRequest] = useState(addRequest);
	const [saved, setSaved] = useState(false);
	const draftPosition = draft.locked ?? (onSeek ? Math.floor(currentTime) : 0);
	const editEditor = useRef<HTMLFormElement>(null);
	const focusAfterClose = useRef<{ noteId?: string } | null>(null);
	const rememberFocus = (editor: HTMLElement | null, noteId?: string) => {
		const active = document.activeElement;
		if (active === document.body || editor?.contains(active)) focusAfterClose.current = { noteId };
	};
	const restoreFocus = (button: HTMLElement | null, noteId?: string) => {
		if (!button || !focusAfterClose.current || focusAfterClose.current.noteId !== noteId) return;
		focusAfterClose.current = null;
		button.focus();
	};
	const closeEdit = (noteId: string) => {
		rememberFocus(editEditor.current, noteId);
		setEditing(null);
	};
	const refresh = () => Promise.all([client.invalidateQueries({ queryKey: lessonNotesKey(mediaId) }), client.invalidateQueries({ queryKey: ['notes'], exact: true })]);
	const create = useMutation({
		mutationKey: ['create-note', mediaId],
		mutationFn: (note: { position: number; content: string }) => transport.createNote(mediaId, note.position, note.content),
		onSuccess: (_, note) => {
			// Only what was sent is saved: text typed meanwhile stays in the editor as the next note.
			setDraft((value) => {
				const rest = value.content.trimStart().startsWith(note.content) ? value.content.trimStart().slice(note.content.length).trimStart() : value.content;
				return rest ? { ...value, content: rest } : NO_DRAFT;
			});
			setSaved(true);
			return refresh();
		}
	});
	// Read from the client, so leaving and coming back while a save is under way does not send it twice.
	const creating = useIsMutating({ mutationKey: ['create-note', mediaId] }) > 0;
	// The lesson's timestamp is not part of an edit: updateNote changes only the text.
	const update = useMutation({ mutationFn: ({ id, content }: { id: string; content: string }) => transport.updateNote(id, content), onSuccess: (_, note) => {
		setSaved(true);
		// Text typed while saving keeps the form open.
		if (editing?.id === note.id && editing.content.trim() === note.content) closeEdit(note.id);
		return refresh();
	} });
	const remove = useMutation({ mutationFn: (noteId: string) => transport.deleteNote(noteId), onSuccess: () => { setDeleting(null); setSaved(false); return refresh(); } });

	// The `n` shortcut (or the player's note button) pins the editor to the current time and puts the cursor in it.
	if (addRequest !== lastRequest) {
		setLastRequest(addRequest);
		setDraft((value) => ({ ...value, locked: onSeek ? Math.floor(currentTime) : 0 }));
		setFocusDraft((value) => value + 1);
	}

	const save = () => {
		if (draft.content.trim() && !creating) create.mutate({ position: draftPosition, content: draft.content.trim() });
	};
	const saveEdit = () => {
		if (editing?.content.trim() && !update.isPending) update.mutate({ id: editing.id, content: editing.content.trim() });
	};
	const onKeyDown = (event: KeyboardEvent) => {
		if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
			event.preventDefault();
			save();
		}
	};
	const onEditKeyDown = (event: KeyboardEvent) => {
		if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
			event.preventDefault();
			saveEdit();
		}
	};
	const items: StudyNote[] = [...(notes.data ?? [])].sort((a, b) => a.positionSeconds - b.positionSeconds);
	const error = create.error?.message || update.error?.message || remove.error?.message;
	const when = formatDuration(draftPosition);

	return (
		<div className="space-y-3">
			{notes.isRefetchError && <QueryFailure message={notes.error.message} retry={() => void notes.refetch()} />}
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
			<NoteEditor
				key={focusDraft}
				id="note-draft"
				label={onSeek ? tr(`Note at ${when}`, `Nota em ${when}`) : tr('Note text', 'Texto da nota')}
				focusOnOpen={focusDraft > 0}
				rows={4}
				compact
				value={draft.content}
				onChange={(content) => setDraft((value) => ({ locked: content ? value.locked ?? draftPosition : null, content }))}
				onKeyDown={onKeyDown}
				describedBy="note-draft-hint"
				chip={onSeek ? <span className="mr-1.5 inline-flex h-6 items-center rounded-md bg-ink-blue-soft px-2 font-mono text-xs font-medium tabular-nums text-ink-blue-text">{when}</span> : undefined}
				footer={<>
					<span className="text-xs text-muted-foreground">Markdown · <span aria-hidden="true" className="font-mono text-[11px]">Ctrl ↵</span><span id="note-draft-hint" className="sr-only">. {tr('Ctrl+Enter saves the note.', 'Ctrl+Enter salva a nota.')}</span></span>
					<div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
						{onMakeCard && <Button type="button" variant="outline" size="sm" disabled={!draft.content.trim()} onClick={() => onMakeCard({ content: draft.content.trim(), positionSeconds: draftPosition })}>{tr('Make card', 'Virar cartão')}</Button>}
						<Button type="button" size="sm" aria-label={creating ? tr('Saving note…', 'Salvando nota…') : tr('Save note', 'Salvar nota')} onClick={save} disabled={creating || !draft.content.trim()}>
							{creating ? tr('Saving…', 'Salvando…') : tr('Save', 'Salvar')}
						</Button>
					</div>
				</>}
			/>
			<p role="status" aria-live="polite" className="text-xs text-muted-foreground empty:hidden">{saved ? tr('Note saved', 'Nota salva') : ''}</p>
			<div className="flex items-center justify-between gap-2 border-t border-[var(--study-rule)] pt-3 text-xs text-muted-foreground">
				<span>{onSeek ? tr('In this lesson · by time', 'Nesta aula · por tempo') : tr('In this lesson', 'Nesta aula')}</span>
				{allNotesTo && <Link to={allNotesTo} className="inline-flex min-h-7 items-center font-medium text-muted-foreground hover:text-foreground hover:underline">{tr('All in course →', 'Todas do curso →')}</Link>}
			</div>
			{notes.isPending ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('Loading notes…', 'Carregando notas…')}</p>
			) : notes.isError && !notes.data ? (
				<QueryFailure message={notes.error.message} retry={() => void notes.refetch()} />
			) : items.length === 0 ? (
				<div className="flex flex-col items-center justify-center gap-1 py-8 text-center">
					<p className="text-sm font-medium text-foreground">{tr('No notes in this lesson', 'Nenhuma nota nesta aula')}</p>
					{onSeek && <p className="max-w-[26ch] text-xs text-muted-foreground">{tr('Press N to take a note at the current video time.', 'Aperte N para anotar no tempo atual do vídeo.')}</p>}
				</div>
			) : (
				<ol className="flex flex-col">
					{items.map((note) => (
						<li key={note.noteId} className="grid grid-cols-[52px_1fr] gap-2.5 border-t border-[var(--study-rule)] py-3 first:border-t-0">
							{onSeek ? (
								<button type="button" onClick={() => onSeek(note.positionSeconds)} aria-label={tr(`Play from ${formatDuration(note.positionSeconds)}`, `Reproduzir de ${formatDuration(note.positionSeconds)}`)} className="group/chip inline-flex min-h-11 min-w-11 items-center justify-center focus-visible:outline-2 focus-visible:outline-ring"><span className="h-[22px] items-center justify-center self-start rounded-md bg-ink-blue-soft font-mono text-xs font-medium tabular-nums text-ink-blue-text group-hover/chip:underline focus-visible:outline-2 focus-visible:outline-ring inline-flex min-w-[46px] items-center justify-center">{formatDuration(note.positionSeconds)}</span></button>
							) : <span />}
							<div className="flex min-w-0 flex-col gap-1.5">
								{editing?.id === note.noteId ? (
									<form ref={editEditor} className="space-y-2" onSubmit={(event) => { event.preventDefault(); saveEdit(); }}>
										<NoteEditor id={`edit-${note.noteId}`} label={tr('Note text', 'Texto da nota')} focusOnOpen rows={4} value={editing.content} onChange={(content) => setEditing({ ...editing, content })} onKeyDown={onEditKeyDown} />
										<div className="flex justify-end gap-2">
											<Button type="button" variant="ghost" onClick={() => closeEdit(note.noteId)} disabled={update.isPending}>{tr('Cancel', 'Cancelar')}</Button>
											<Button type="submit" disabled={update.isPending || !editing.content.trim()}>{update.isPending ? tr('Saving…', 'Salvando…') : tr('Save', 'Salvar')}</Button>
										</div>
									</form>
								) : (
									<>
										<div className="font-reading text-sm leading-[1.55] text-secondary-foreground"><NoteBody text={note.content} /></div>
										<div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
											<span>{new Date(note.createdAt * 1000).toLocaleDateString(getLocale(), { month: 'short', day: 'numeric' })}</span>
											<button ref={(button) => restoreFocus(button, note.noteId)} type="button" className="inline-flex min-h-7 items-center hover:text-foreground hover:underline" onClick={() => setEditing({ id: note.noteId, content: note.content })} aria-label={tr(`Edit note at ${formatDuration(note.positionSeconds)}`, `Editar nota em ${formatDuration(note.positionSeconds)}`)}>{tr('Edit', 'Editar')}</button>
											{onMakeCard && <button type="button" className="inline-flex min-h-7 items-center hover:text-foreground hover:underline" onClick={() => onMakeCard(note)} title={tr('Create a review card from this note', 'Criar um cartão de revisão desta nota')} aria-label={tr(`Make card from note at ${formatDuration(note.positionSeconds)}`, `Virar cartão da nota em ${formatDuration(note.positionSeconds)}`)}>{tr('Make card', 'Virar cartão')}</button>}
											<button type="button" className="inline-flex min-h-7 items-center hover:text-foreground hover:underline" onClick={() => setDeleting(note)} disabled={remove.isPending} aria-label={tr(`Delete note at ${formatDuration(note.positionSeconds)}`, `Excluir nota em ${formatDuration(note.positionSeconds)}`)}>{tr('Delete', 'Excluir')}</button>
										</div>
									</>
								)}
							</div>
						</li>
					))}
				</ol>
			)}
			<ConfirmDelete
				open={deleting !== null}
				onOpenChange={(open) => !open && setDeleting(null)}
				title={tr('Delete this note?', 'Excluir esta nota?')}
				description={tr('The note is removed for good. The lesson and your progress stay as they are.', 'A nota será removida para sempre. A aula e o progresso continuam como estão.')}
				label={tr('Delete note', 'Excluir nota')}
				pending={remove.isPending}
				onConfirm={() => { if (deleting) remove.mutate(deleting.noteId); }}
			/>
		</div>
	);
}
