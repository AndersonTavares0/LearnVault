import { QueryFailure } from '@/components/query-failure';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { PenLine } from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';
import { Markdown } from '@/components/markdown';
import { NoteEditor } from '@/components/note-editor';
import { timeChip } from '@/components/player/player-panel';
import { useDraft } from '@/components/player/study-drafts';
import { Button } from '@/components/ui/button';
import { useStore } from '@/hooks/use-store';
import { cn } from '@/lib/utils';
import { getLocale, tr } from '@/lib/i18n';
import { formatDuration } from '@/lib/player';
import { transport, type StudyNote } from '@/lib/transport';
import { deleteWithUndo, pendingDeletes } from '@/lib/undo';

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
			{long && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn(textAction, 'text-xs text-muted-foreground')}>{open ? tr('Show less', 'Mostrar menos') : tr('Show more', 'Mostrar mais')}</button>}
		</div>
	);
}

const textAction = 'inline-flex min-h-8 items-center rounded-md underline decoration-[var(--border-strong)] underline-offset-4 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none touch:min-h-11 touch:min-w-11';

type NoteDraft = { locked: number | null; content: string };
const NO_DRAFT: NoteDraft = { locked: null, content: '' };

/** Timestamped notes for one lesson; a note's time button seeks the player when playback time exists. */
export function StudyNotes({ mediaId, currentTime, onSeek, addRequest, onMakeCard, allNotesTo, onTypingStart, onTypingEnd }: { mediaId: string; currentTime: number; onSeek?: (seconds: number) => void; addRequest: number; onMakeCard?: (note: Pick<StudyNote, 'content' | 'positionSeconds'>) => void; allNotesTo?: string; onTypingStart?: () => void; onTypingEnd?: () => void }) {
	const client = useQueryClient();
	const notes = useLessonNotes(mediaId);
	const [draft, setDraft] = useDraft(`note:${mediaId}`, NO_DRAFT);
	const [composerOpen, setComposerOpen] = useState<boolean | null>(null);
	const [focusDraft, setFocusDraft] = useState(0);
	const composer = useRef<HTMLDivElement>(null);
	const composerToggle = useRef<HTMLButtonElement>(null);
	const [editing, setEditing] = useDraft<{ id: string; content: string } | null>(`edit:${mediaId}`, null);
	const hidden = useStore(pendingDeletes);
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
		onTypingEnd?.();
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
			onTypingEnd?.();
			if (composer.current?.contains(document.activeElement) || document.activeElement === document.body) {
				composer.current?.querySelector('textarea')?.focus();
			}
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
	const deleteNote = (note: StudyNote) => {
		const { noteId } = note;
		setSaved(false);
		deleteWithUndo({
			ids: [noteId],
			text: tr('Note deleted', 'Nota excluída'),
			failureText: tr('Could not delete the note. It is back in the list.', 'Não foi possível excluir a nota. Ela voltou para a lista.'),
			commit: async (options) => {
				await (options?.unloading ? transport.deleteNote(noteId, { keepalive: true }) : transport.deleteNote(noteId));
				client.setQueryData<StudyNote[]>(lessonNotesKey(mediaId), (list = []) => list.filter((item) => item.noteId !== noteId));
				client.setQueryData<StudyNote[]>(['notes'], (list) => list?.filter((item) => item.noteId !== noteId));
				void client.invalidateQueries({ queryKey: lessonNotesKey(mediaId) });
				void client.invalidateQueries({ queryKey: ['notes'], exact: true });
				void client.invalidateQueries({ queryKey: ['search'] });
			}
		});
		requestAnimationFrame(() => composerToggle.current?.focus());
	};

	// The `n` shortcut (or the player's note button) pins the editor to the current time and puts the cursor in it.
	if (addRequest !== lastRequest) {
		setLastRequest(addRequest);
		setDraft((value) => ({ ...value, locked: onSeek ? Math.floor(currentTime) : 0 }));
		setComposerOpen(true);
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
	const items: StudyNote[] = [...(notes.data ?? [])].filter((note) => !hidden.has(note.noteId)).sort((a, b) => a.positionSeconds - b.positionSeconds);
	const error = create.error?.message || update.error?.message;
	const when = formatDuration(draftPosition);
	const hasDraft = Boolean(draft.content.trim());
	const showComposer = composerOpen ?? (draft.content !== '');

	return (
		<div id="lesson-notes" className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
				<div className="flex flex-wrap items-center gap-x-3">
					<h2 className="text-sm font-medium">{tr('Saved notes', 'Notas salvas')}</h2>
					{allNotesTo && <Link to={allNotesTo} className={cn(textAction, 'text-xs text-muted-foreground')}>{tr('All course notes', 'Notas do curso')}</Link>}
				</div>
				<Button ref={composerToggle} type="button" variant="outline" size="sm" aria-expanded={showComposer} aria-controls={showComposer ? 'lesson-note-composer' : undefined} onClick={() => {
					setComposerOpen(!showComposer);
					if (showComposer) onTypingEnd?.();
					else setFocusDraft((value) => value + 1);
				}}>
					{!showComposer && <PenLine aria-hidden="true" />}
					{showComposer ? tr('Close editor', 'Fechar editor') : hasDraft ? tr('Continue draft', 'Continuar rascunho') : tr('New note', 'Nova nota')}
				</Button>
			</div>
			{notes.isRefetchError && <QueryFailure message={notes.error.message} retry={() => void notes.refetch()} />}
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
			{showComposer && <div ref={composer} id="lesson-note-composer">
				<NoteEditor
					key={focusDraft}
					id="note-draft"
					label={onSeek ? tr(`Note at ${when}`, `Nota em ${when}`) : tr('Note text', 'Texto da nota')}
					focusOnOpen={focusDraft > 0}
					rows={2}
					placeholder={tr('Write a note…', 'Escreva uma nota…')}
					compact
					value={draft.content}
					onChange={(content) => {
						setSaved(false);
						onTypingStart?.();
						setDraft((value) => ({ locked: content ? value.locked ?? draftPosition : null, content }));
					}}
					onKeyDown={onKeyDown}
					describedBy="note-draft-hint"
					chip={onSeek ? <span className={cn(timeChip, 'mr-1.5 touch:mr-0')}>{when}</span> : undefined}
					footer={<>
						<span id="note-draft-hint" className="sr-only">{tr('Ctrl+Enter or Command+Enter saves the note.', 'Ctrl+Enter ou Command+Enter salva a nota.')}</span>
						<p role="status" className="text-xs text-muted-foreground">{saved ? tr('Note saved', 'Nota salva') : ''}</p>
						<div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
							{onMakeCard && hasDraft && <Button type="button" variant="ghost" size="sm" className="underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current" onClick={() => onMakeCard({ content: draft.content.trim(), positionSeconds: draftPosition })}>{tr('Make card', 'Virar cartão')}</Button>}
							<Button type="button" size="sm" aria-label={creating ? tr('Saving note…', 'Salvando nota…') : tr('Save note', 'Salvar nota')} onClick={save} disabled={creating || !hasDraft}>
								{creating ? tr('Saving…', 'Salvando…') : tr('Save note', 'Salvar nota')}
							</Button>
						</div>
					</>}
				/>
			</div>}
			{notes.isPending ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('Loading notes…', 'Carregando notas…')}</p>
			) : notes.isError && !notes.data ? (
				<QueryFailure message={notes.error.message} retry={() => void notes.refetch()} />
			) : items.length === 0 ? (
				<p className="text-sm text-muted-foreground">{tr('No notes in this lesson', 'Nenhuma nota nesta aula')}</p>
			) : (
				<ol className="flex flex-col">
					{items.map((note) => (
						<li key={note.noteId} className={cn('grid gap-2.5 border-t border-[var(--study-rule)] py-3', onSeek && 'grid-cols-[auto_1fr]')}>
							{onSeek ? (
								<button type="button" onClick={() => onSeek(note.positionSeconds)} aria-label={tr(`Play from ${formatDuration(note.positionSeconds)}`, `Reproduzir de ${formatDuration(note.positionSeconds)}`)} className="group/chip -mt-0.5 inline-flex min-h-7 min-w-11 items-start self-start rounded-md focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none touch:min-h-11"><span className={cn(timeChip, 'group-hover/chip:underline')}>{formatDuration(note.positionSeconds)}</span></button>
							) : null}
							<div className="flex min-w-0 flex-col gap-1.5">
								{editing?.id === note.noteId ? (
									<form ref={editEditor} className="space-y-2" onSubmit={(event) => { event.preventDefault(); saveEdit(); }}>
										<NoteEditor id={`edit-${note.noteId}`} label={tr('Note text', 'Texto da nota')} focusOnOpen rows={4} value={editing.content} onChange={(content) => { onTypingStart?.(); setEditing({ ...editing, content }); }} onKeyDown={onEditKeyDown} />
										<div className="flex justify-end gap-2">
											<Button type="button" variant="outline" onClick={() => closeEdit(note.noteId)} disabled={update.isPending}>{tr('Cancel', 'Cancelar')}</Button>
											<Button type="submit" disabled={update.isPending || !editing.content.trim()}>{update.isPending ? tr('Saving…', 'Salvando…') : tr('Save', 'Salvar')}</Button>
										</div>
									</form>
								) : (
									<>
										<NoteBody text={note.content} />
										<div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
											<span>{new Date(note.createdAt * 1000).toLocaleDateString(getLocale(), { month: 'short', day: 'numeric' })}</span>
											<button ref={(button) => restoreFocus(button, note.noteId)} type="button" className={textAction} onClick={() => setEditing({ id: note.noteId, content: note.content })} aria-label={tr(`Edit note at ${formatDuration(note.positionSeconds)}`, `Editar nota em ${formatDuration(note.positionSeconds)}`)}>{tr('Edit', 'Editar')}</button>
											{onMakeCard && <button type="button" className={textAction} onClick={() => onMakeCard(note)} title={tr('Create a review card from this note', 'Criar um cartão de revisão desta nota')} aria-label={tr(`Make card from note at ${formatDuration(note.positionSeconds)}`, `Virar cartão da nota em ${formatDuration(note.positionSeconds)}`)}>{tr('Make card', 'Virar cartão')}</button>}
											<button type="button" className={textAction} onClick={() => deleteNote(note)} aria-label={tr(`Delete note at ${formatDuration(note.positionSeconds)}`, `Excluir nota em ${formatDuration(note.positionSeconds)}`)}>{tr('Delete', 'Excluir')}</button>
										</div>
									</>
								)}
							</div>
						</li>
					))}
				</ol>
			)}
		</div>
	);
}
