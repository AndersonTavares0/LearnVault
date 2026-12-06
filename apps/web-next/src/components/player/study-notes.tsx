import { QueryFailure } from '@/components/query-failure';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PenLine, Pencil, SquarePlus, Trash2 } from 'lucide-react';
import { Link } from 'react-router';
import { useRef, useState, type KeyboardEvent } from 'react';
import { ConfirmDelete } from '@/components/confirm-delete';
import { Markdown } from '@/components/markdown';
import { NoteEditor } from '@/components/note-editor';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { getLocale, tr } from '@/lib/i18n';
import { formatDuration } from '@/lib/player';
import { transport, type StudyNote } from '@/lib/transport';

export const lessonNotesKey = (mediaId: string) => ['notes', mediaId] as const;

export function useLessonNotes(mediaId: string | null) {
	return useQuery({ queryKey: lessonNotesKey(mediaId ?? ''), enabled: Boolean(mediaId), queryFn: () => transport.listNotes(mediaId!) });
}

/** The amber timestamp chip: a note's time, and the draft's time while it is being written. */
const chip = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-md bg-ink-blue-soft px-2 font-mono text-xs font-medium tabular-nums text-ink-blue-text underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring';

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

/** Timestamped notes for one lesson; a note's time button seeks the player when playback time exists. */
export function StudyNotes({ mediaId, currentTime, onSeek, addRequest, onMakeCard, allNotesTo }: { mediaId: string; currentTime: number; onSeek?: (seconds: number) => void; addRequest: number; onMakeCard?: (note: StudyNote) => void; allNotesTo?: string }) {
	const client = useQueryClient();
	const notes = useLessonNotes(mediaId);
	const [draft, setDraft] = useState<{ position: number; content: string } | null>(null);
	const [editing, setEditing] = useState<{ id: string; content: string } | null>(null);
	const [deleting, setDeleting] = useState<StudyNote | null>(null);
	const [lastRequest, setLastRequest] = useState(addRequest);
	const [saved, setSaved] = useState(false);
	const draftEditor = useRef<HTMLDivElement>(null);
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
	const closeDraft = () => {
		rememberFocus(draftEditor.current);
		setDraft(null);
	};
	const closeEdit = (noteId: string) => {
		rememberFocus(editEditor.current, noteId);
		setEditing(null);
	};
	const refresh = () => Promise.all([client.invalidateQueries({ queryKey: lessonNotesKey(mediaId) }), client.invalidateQueries({ queryKey: ['notes'], exact: true })]);
	const create = useMutation({ mutationFn: (note: { position: number; content: string }) => transport.createNote(mediaId, note.position, note.content), onSuccess: () => { closeDraft(); setSaved(true); return refresh(); } });
	// The lesson's timestamp is not part of an edit: updateNote changes only the text.
	const update = useMutation({ mutationFn: ({ id, content }: { id: string; content: string }) => transport.updateNote(id, content), onSuccess: (_, note) => { closeEdit(note.id); setSaved(true); return refresh(); } });
	const remove = useMutation({ mutationFn: (noteId: string) => transport.deleteNote(noteId), onSuccess: () => { setDeleting(null); setSaved(false); return refresh(); } });

	// The `n` shortcut asks the panel to open a draft at the current time.
	if (addRequest !== lastRequest) {
		setLastRequest(addRequest);
		if (!draft) setDraft({ position: Math.floor(currentTime), content: '' });
	}

	const save = () => {
		if (draft?.content.trim() && !create.isPending) create.mutate({ position: draft.position, content: draft.content.trim() });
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

	return (
		<div className="max-w-[70ch] space-y-3">
			{notes.isRefetchError && <QueryFailure message={notes.error.message} retry={() => void notes.refetch()} />}
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
			{draft ? (
				<div ref={draftEditor} className="space-y-2">
					<p className="text-xs text-muted-foreground">{onSeek ? tr(`New note at ${formatDuration(draft.position)}`, `Nova nota em ${formatDuration(draft.position)}`) : tr('New note', 'Nova nota')}</p>
					<NoteEditor id="note-draft" label={onSeek ? tr(`Note at ${formatDuration(draft.position)}`, `Nota em ${formatDuration(draft.position)}`) : tr('Note text', 'Texto da nota')} focusOnOpen rows={6} value={draft.content} onChange={(content) => setDraft({ ...draft, content })} onKeyDown={onKeyDown} describedBy="note-draft-hint" />
					<div className="flex flex-wrap items-center justify-between gap-x-3">
						<p id="note-draft-hint" className="text-xs text-muted-foreground max-lg:sr-only">{tr('Ctrl+Enter saves the note.', 'Ctrl+Enter salva a nota.')}</p>
						<div className="ml-auto flex gap-2">
							<Button variant="ghost" onClick={closeDraft} disabled={create.isPending}>{tr('Cancel', 'Cancelar')}</Button>
							<Button onClick={save} disabled={create.isPending || !draft.content.trim()}>{create.isPending ? tr('Saving…', 'Salvando…') : tr('Save note', 'Salvar nota')}</Button>
						</div>
					</div>
				</div>
			) : !notes.isPending && (!notes.isError || notes.data) ? (
				<Button ref={(button) => restoreFocus(button)} variant="outline" onClick={() => setDraft({ position: onSeek ? Math.floor(currentTime) : 0, content: '' })}>
					<PenLine aria-hidden="true" />{onSeek ? tr(`Write a note at ${formatDuration(currentTime)}`, `Escrever uma nota em ${formatDuration(currentTime)}`) : tr('Write a note', 'Escrever uma nota')}
				</Button>
			) : null}
			<p role="status" aria-live="polite" className="text-xs text-muted-foreground empty:hidden">{saved ? tr('Note saved', 'Nota salva') : ''}</p>
			{notes.isPending ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('Loading notes…', 'Carregando notas…')}</p>
			) : notes.isError && !notes.data ? (
				<QueryFailure message={notes.error.message} retry={() => void notes.refetch()} />
			) : items.length === 0 ? (
				!draft && <p className="text-sm text-muted-foreground">{tr('No notes in this lesson yet.', 'Ainda não há notas nesta aula.')}</p>
			) : (
				<ul className="divide-y divide-[var(--study-rule)]">
					{items.map((note) => (
						<li key={note.noteId} className="group/note py-2">
							<div className="flex items-center gap-2">
								{onSeek && (
									<button type="button" onClick={() => onSeek(note.positionSeconds)} aria-label={tr(`Play from ${formatDuration(note.positionSeconds)}`, `Reproduzir de ${formatDuration(note.positionSeconds)}`)} className={chip}>
										{formatDuration(note.positionSeconds)}
									</button>
								)}
								<p className="text-xs text-muted-foreground">{new Date(note.createdAt * 1000).toLocaleDateString(getLocale(), { month: 'short', day: 'numeric' })}</p>
								{editing?.id !== note.noteId && (
									// Quiet on desktop until the note is hovered or focused; always shown on touch.
									<div className="-mr-2 ml-auto flex items-center lg:opacity-0 lg:transition-opacity lg:group-focus-within/note:opacity-100 lg:group-hover/note:opacity-100">
										{onMakeCard && (
											<Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => onMakeCard(note)} title={tr('Create a review card from this note', 'Criar um cartão de revisão desta nota')} aria-label={tr(`Make card from note at ${formatDuration(note.positionSeconds)}`, `Criar cartão da nota em ${formatDuration(note.positionSeconds)}`)}>
												<SquarePlus />{tr('Card', 'Cartão')}
											</Button>
										)}
										<Button ref={(button) => restoreFocus(button, note.noteId)} variant="ghost" size="icon" className="text-muted-foreground" onClick={() => setEditing({ id: note.noteId, content: note.content })} aria-label={tr(`Edit note at ${formatDuration(note.positionSeconds)}`, `Editar nota em ${formatDuration(note.positionSeconds)}`)}>
											<Pencil />
										</Button>
										<Button variant="ghost" size="icon" className="text-muted-foreground" onClick={() => setDeleting(note)} disabled={remove.isPending} aria-label={tr(`Delete note at ${formatDuration(note.positionSeconds)}`, `Excluir nota em ${formatDuration(note.positionSeconds)}`)}>
											<Trash2 />
										</Button>
									</div>
								)}
							</div>
							{editing?.id === note.noteId ? (
								<form ref={editEditor} className="mt-1 space-y-2" onSubmit={(event) => { event.preventDefault(); saveEdit(); }}>
									<NoteEditor id={`edit-${note.noteId}`} label={tr('Note text', 'Texto da nota')} focusOnOpen rows={4} value={editing.content} onChange={(content) => setEditing({ ...editing, content })} onKeyDown={onEditKeyDown} />
									<div className="flex justify-end gap-2">
										<Button type="button" variant="ghost" onClick={() => closeEdit(note.noteId)} disabled={update.isPending}>{tr('Cancel', 'Cancelar')}</Button>
										<Button type="submit" disabled={update.isPending || !editing.content.trim()}>{update.isPending ? tr('Saving…', 'Salvando…') : tr('Save', 'Salvar')}</Button>
									</div>
								</form>
							) : (
								<div className="text-ink-blue-text"><NoteBody text={note.content} /></div>
							)}
						</li>
					))}
				</ul>
			)}
			{allNotesTo && items.length > 0 && <Link to={allNotesTo} className="inline-flex min-h-11 items-center text-sm font-medium text-muted-foreground hover:text-foreground">{tr('All notes for this course', 'Todas as notas deste curso')}</Link>}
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
