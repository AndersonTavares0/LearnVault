import { PageSkeleton } from '@/components/skeleton';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Download, NotebookPen, Play, Search } from 'lucide-react';
import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useSearchParams } from 'react-router';
import { GONE } from '@/components/course-picker';
import { EmptyState, ResumeOrBrowse } from '@/components/empty-state';
import { FilterGroup } from '@/components/filter-group';
import { Markdown } from '@/components/markdown';
import { NoteEditor } from '@/components/note-editor';
import { useDraft } from '@/components/player/study-drafts';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useLocale } from '@/hooks/use-locale';
import { useStore } from '@/hooks/use-store';
import { displayLessonTitle } from '@/lib/catalog';
import { coverIndex } from '@/lib/cover';
import { getLocale, tr } from '@/lib/i18n';
import { findLessonPdf } from '@/lib/pdf';
import { studySyncSupported } from '@/lib/player';
import { findLessonLocation, href, type LessonLocation } from '@/lib/router';
import { dayKey, formatNotePosition, notesToMarkdown } from '@/lib/notes-export';
import { normalizeForSearch } from '@/lib/search';
import { transport, type StudyNote } from '@/lib/transport';
import { deleteWithUndo, pendingDeletes } from '@/lib/undo';
import { cn } from '@/lib/utils';
import { useCatalog, useNotes } from '@/app/data';
import { QueryFailure } from '@/components/query-failure';
import { PageHeader } from '@/app/shell';

type Entry = { note: StudyNote; location: LessonLocation | null };

const goneTitle = () => tr('Lessons no longer in the library', 'Aulas que não estão mais na biblioteca');
const noteCourse = (location: LessonLocation | null) => location?.courseId ?? GONE;
const noteTitle = ({ location, note }: Entry) => location
	? displayLessonTitle(location.lesson.title, location.moduleTitle)
	: note.relativePath ?? tr('Unknown lesson', 'Aula desconhecida');
/** "today", "yesterday", then a short date; the full date stays in the tooltip. */
function dayFormatter(): (seconds: number) => string {
	// Building an Intl formatter costs more than using it, so one set serves every note of a render.
	const relative = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' });
	const short = new Intl.DateTimeFormat(getLocale(), { day: 'numeric', month: 'short' });
	const withYear = new Intl.DateTimeFormat(getLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
	const now = new Date();
	return (seconds) => {
		const date = new Date(seconds * 1000);
		const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86400000);
		if (days === 0 || days === 1) return relative.format(-days, 'day');
		return (date.getFullYear() === now.getFullYear() ? short : withYear).format(date);
	};
}

type NoteSort = 'recent' | 'oldest' | 'title';

const isPdfNote = (location: LessonLocation | null) => Boolean(location && findLessonPdf(location.lesson));

/** A course heading with its cloth colour; notes of lessons that are gone have no course and no colour. */
function CourseName({ id, title }: { id: string; title: string }) {
	return <>{id !== GONE && <span aria-hidden="true" className={`cloth-tick cover-g${coverIndex(id, title)} h-4 w-1.5 shrink-0 rounded-[2px]`} />}<span className="line-clamp-2 min-w-0 text-balance">{title}</span></>;
}

/** The lesson over its notes; the title is the way to open it. */
function LessonName({ title, location }: { title: string; location: LessonLocation | null }) {
	if (!location) return title;
	return <Link to={href('course', location.courseId, location.lesson.path).replace(/^#/, '')} className="rounded-sm underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{title}</Link>;
}

const ROW_ACTION = 'min-h-6 rounded-sm px-1.5 underline decoration-[var(--border-strong)] underline-offset-4 touch:min-h-11 touch:min-w-11 hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';
const CHIP = 'relative inline-flex items-center gap-1 rounded-md px-1.5 py-px text-xs font-medium';

/** Notes start from the notes: every note, newest lesson first, filtered by course on demand. */
export function NotesPage() {
	useLocale();
	const [params] = useSearchParams();
	const notes = useNotes();
	const catalog = useCatalog();
	if (!studySyncSupported) return <PageHeader icon={NotebookPen} title={tr('Notes', 'Notas')} description={tr('Study tracking is off on this server.', 'O acompanhamento de estudo está desligado neste servidor.')} />;
	// Wait for both lists: without the catalog every note would look like it belongs to a lesson that is gone.
	if (notes.isPending || catalog.isPending) return <PageSkeleton label={tr('Loading notes…', 'Carregando notas…')} />;
	if (notes.isError || (catalog.isError && !catalog.data)) {
		const failed = notes.isError ? notes : catalog;
		return <QueryFailure page message={tr('Could not load your notebook.', 'Não foi possível carregar seu caderno.')} retry={() => void failed.refetch()} />;
	}
	return <Notebook courseId={params.get('course')} />;
}

/**
 * The notes as a notebook, of every course or of one: grouped by lesson (or by date) and ordered
 * by the moment in the lesson, searchable by text or lesson.
 */
function Notebook({ courseId }: { courseId: string | null }) {
	const [, setParams] = useSearchParams();
	const notes = useNotes();
	const catalog = useCatalog();
	const client = useQueryClient();
	const [query, setQuery] = useState('');
	const [view, setView] = useState<'lesson' | 'date'>('lesson');
	const [sort, setSort] = useState<NoteSort>('recent');
	const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
	const [editing, setEditing] = useDraft<{ id: string; content: string } | null>('edit:notes', null);
	const hidden = useStore(pendingDeletes);
	const editForm = useRef<HTMLFormElement>(null);
	const closeEdit = (noteId: string) => {
		if (editing?.id !== noteId) return;
		const active = document.activeElement;
		const returnFocus = active === document.body || editForm.current?.contains(active);
		// The form took the place of the Edit button, so the button has to be back before it gets focus.
		flushSync(() => setEditing(null));
		if (returnFocus) document.getElementById(`edit-button-${noteId}`)?.focus();
	};
	const refresh = () => client.invalidateQueries({ queryKey: ['notes'] });
	const update = useMutation({ mutationFn: ({ id, content }: { id: string; content: string }) => transport.updateNote(id, content), onSuccess: (_, note) => { closeEdit(note.id); return refresh(); } });
	const deleteNote = (note: StudyNote) => {
		const { noteId, mediaId } = note;
		deleteWithUndo({
			ids: [noteId],
			text: tr('Note deleted', 'Nota excluída'),
			failureText: tr('Could not delete the note. It is back in the list.', 'Não foi possível excluir a nota. Ela voltou para a lista.'),
			commit: async () => {
				await transport.deleteNote(noteId);
				client.setQueryData<StudyNote[]>(['notes'], (list = []) => list.filter((item) => item.noteId !== noteId));
				client.setQueryData<StudyNote[]>(['notes', mediaId], (list) => list?.filter((item) => item.noteId !== noteId));
				void client.invalidateQueries({ queryKey: ['notes'] });
			}
		});
	};

	const { groups, matches, courseTitle, courses, inScope, totalNotes } = useMemo(() => {
		const needle = normalizeForSearch(query.trim());
		const entries: Entry[] = (notes.data ?? []).filter((note) => !hidden.has(note.noteId)).map((note) => ({ note, location: findLessonLocation(catalog.data ?? null, note.mediaId) }));
		const named = new Map<string, { title: string; count: number }>();
		for (const { location } of entries) {
			const id = noteCourse(location);
			named.set(id, { title: location?.courseTitle ?? goneTitle(), count: (named.get(id)?.count ?? 0) + 1 });
		}
		const courses = [...named].map(([id, value]) => ({ id, ...value })).sort((a, b) => a.title.localeCompare(b.title, getLocale()));
		const courseTitle = courseId === null ? tr('All courses', 'Todos os cursos') : named.get(courseId)?.title ?? (courseId === GONE ? goneTitle() : (catalog.data?.nodes ?? []).find((node) => node.courseId === courseId)?.title ?? courseId);
		const inScope = entries.filter(({ location }) => courseId === null || noteCourse(location) === courseId).length;
		const matches = entries.filter((entry) => (courseId === null || noteCourse(entry.location) === courseId) && (!needle || [entry.note.content, entry.location?.courseTitle, noteTitle(entry), entry.note.relativePath].some((text) => text && normalizeForSearch(text).includes(needle))));
		const byLesson = new Map<string, { lesson: string; location: LessonLocation | null; updatedAt: number; items: Entry[] }>();
		for (const entry of matches) {
			const group = byLesson.get(entry.note.mediaId) ?? { lesson: noteTitle(entry), location: entry.location, updatedAt: 0, items: [] };
			group.items.push(entry);
			group.updatedAt = Math.max(group.updatedAt, entry.note.updatedAt);
			byLesson.set(entry.note.mediaId, group);
		}
		const groups = [...byLesson.values()].sort((a, b) => sort === 'title' ? a.lesson.localeCompare(b.lesson, getLocale(), { numeric: true }) : sort === 'oldest' ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt);
		for (const group of groups) group.items.sort((a, b) => a.note.positionSeconds - b.note.positionSeconds);
		return { groups, matches, courseTitle, courses, inScope, totalNotes: entries.length };
	}, [notes.data, hidden, catalog.data, query, courseId, sort]);

	const courseSections = useMemo(() => {
		const sections = new Map<string, { id: string; title: string; count: number; groups: typeof groups }>();
		for (const group of groups) {
			const id = noteCourse(group.location);
			const section = sections.get(id) ?? { id, title: group.location?.courseTitle ?? goneTitle(), count: 0, groups: [] };
			section.count += group.items.length;
			section.groups.push(group);
			sections.set(id, section);
		}
		return [...sections.values()];
	}, [groups]);
	// A long notebook paints its first courses at once; the rest follows in an interruptible render.
	const complete = useDeferredValue(true, false);
	const total = matches.length;
	const dayGroups = useMemo(() => {
		const days = [...new Set(matches.map((entry) => dayKey(entry.note.updatedAt)))].sort().reverse();
		return days.map((day) => {
			const items = matches.filter((entry) => dayKey(entry.note.updatedAt) === day).sort((a, b) => b.note.updatedAt - a.note.updatedAt);
			const byCourse = new Map<string, { id: string; title: string; lessons: Map<string, { title: string; location: LessonLocation | null; items: Entry[] }> }>();
			for (const entry of items) {
				const cId = noteCourse(entry.location);
				const cTitle = entry.location?.courseTitle ?? goneTitle();
				const course = byCourse.get(cId) ?? { id: cId, title: cTitle, lessons: new Map() };
				const lKey = entry.note.mediaId;
				const lTitle = noteTitle(entry);
				const lesson = course.lessons.get(lKey) ?? { title: lTitle, location: entry.location, items: [] };
				lesson.items.push(entry);
				course.lessons.set(lKey, lesson);
				byCourse.set(cId, course);
			}
			return {
				day,
				courses: [...byCourse.values()].map((course) => ({ ...course, lessons: [...course.lessons.values()] }))
			};
		});
	}, [matches]);
	const exportMarkdown = () => {
		const rows = matches.map(({ note, location }) => ({ course: location?.courseTitle ?? goneTitle(), lesson: location?.lesson.title ?? note.relativePath ?? tr('Unknown lesson', 'Aula desconhecida'), positionSeconds: note.positionSeconds, positionLabel: formatNotePosition(note.positionSeconds, isPdfNote(location)), updatedAt: note.updatedAt, content: note.content }));
		const url = URL.createObjectURL(new Blob([notesToMarkdown(rows)], { type: 'text/markdown;charset=utf-8' }));
		const link = document.createElement('a');
		link.href = url;
		link.download = `learnvault-notes-${courseTitle.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'course'}.md`;
		link.click();
		URL.revokeObjectURL(url);
	};

	const count = (value: number) => tr(`${value} ${value === 1 ? 'note' : 'notes'}`, `${value} ${value === 1 ? 'nota' : 'notas'}`);
	// Notes whose lesson left the library are listed together, but that group is not a course.
	const courseCount = courses.filter((course) => course.id !== GONE).length;
	const summary = query.trim() ? tr(`${total} of ${count(inScope)}`, `${total} de ${count(inScope)}`)
		: courseId === null && courseCount > 0 ? tr(`${count(total)} in ${courseCount} ${courseCount === 1 ? 'course' : 'courses'}`, `${count(total)} em ${courseCount} ${courseCount === 1 ? 'curso' : 'cursos'}`) : count(total);
	const courseItems = [{ value: 'all', label: tr('All courses', 'Todos os cursos') }, ...courses.map((course) => ({ value: course.id, label: `${course.title} (${course.count})` })), ...(courseId !== null && inScope === 0 ? [{ value: courseId, label: courseTitle }] : [])];
	const sortItems = [
		{ value: 'recent', label: tr('Newest first', 'Mais recentes') },
		{ value: 'oldest', label: tr('Oldest first', 'Mais antigas') },
		{ value: 'title', label: tr('Lesson title', 'Título da aula') }
	];
	const relativeDay = dayFormatter();
	const longDate = new Intl.DateTimeFormat(getLocale(), { dateStyle: 'long' });
	const renderItem = ({ note, location }: Entry) => {
		const pdf = isPdfNote(location);
		const positionLabel = formatNotePosition(note.positionSeconds, pdf);
		const position = pdf && note.positionSeconds === 0 ? null : note.positionSeconds;
		return <li key={note.noteId} className="group grid grid-cols-[4.25rem_minmax(0,1fr)] gap-x-3 py-3">
			<div>
				{location ? (
					<Link to={href('course', location.courseId, location.lesson.path, position).replace(/^#/, '')} aria-label={pdf ? `${location.lesson.title} · ${positionLabel}` : tr(`Open ${location.lesson.title} at ${positionLabel}`, `Abrir ${location.lesson.title} em ${positionLabel}`)} className={cn(CHIP, "bg-ink-blue-soft text-ink-blue-text after:absolute after:-inset-x-1 after:-inset-y-3 after:content-[''] hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none")}>
						{!pdf && <Play className="size-2.5" aria-hidden="true" />}{positionLabel}
					</Link>
				) : <span className={cn(CHIP, 'bg-[var(--segment)] text-muted-foreground')}>{positionLabel}</span>}
			</div>
			{editing?.id === note.noteId ? (
				<form ref={editForm} className="min-w-0 space-y-2" onSubmit={(event) => { event.preventDefault(); if (!update.isPending && editing.content.trim()) update.mutate({ id: editing.id, content: editing.content.trim() }); }}>
					<label htmlFor={`edit-${note.noteId}`} className="sr-only">{tr('Note text', 'Texto da nota')}</label>
					<NoteEditor id={`edit-${note.noteId}`} focusOnOpen rows={3} value={editing.content} onChange={(content) => setEditing({ ...editing, content })} />
					{update.isError && <p role="alert" className="text-sm text-destructive">{update.error.message}</p>}
					<div className="flex justify-end gap-2">
						<Button type="button" variant="outline" onClick={() => closeEdit(note.noteId)} disabled={update.isPending}>{tr('Cancel', 'Cancelar')}</Button>
						<Button type="submit" disabled={update.isPending || !editing.content.trim()}>{update.isPending ? tr('Saving…', 'Salvando…') : tr('Save', 'Salvar')}</Button>
					</div>
				</form>
			) : (
				<div className="min-w-0">
					<Markdown text={note.content} className="max-w-[68ch] text-sm leading-relaxed" />
					<div className="mt-0.5 flex min-h-6 flex-wrap items-center gap-x-1 text-xs text-muted-foreground touch:-mb-2">
						<time dateTime={new Date(note.updatedAt * 1000).toISOString()} title={longDate.format(note.updatedAt * 1000)} className="mr-1 whitespace-nowrap">{relativeDay(note.updatedAt)}</time>
						{/* Hidden until the row is hovered or focused; still in the tab order, and always shown on touch. */}
						<span className="inline-flex gap-x-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 touch:opacity-100">
							<button id={`edit-button-${note.noteId}`} type="button" className={cn(ROW_ACTION, 'hover:text-foreground')} onClick={() => {
								update.reset();
								setEditing({ id: note.noteId, content: note.content });
							}} aria-label={tr('Edit note', 'Editar nota')}>{tr('Edit', 'Editar')}</button>
							<button type="button" className={cn(ROW_ACTION, 'hover:text-destructive')} onClick={() => deleteNote(note)} aria-label={tr('Delete note', 'Excluir nota')}>{tr('Delete', 'Excluir')}</button>
						</span>
					</div>
				</div>
			)}
		</li>;
	};

	return (
		<div>
			<PageHeader
				icon={NotebookPen}
				title={courseId === null ? tr('Notes', 'Notas') : tr(`${courseTitle} notes`, `Notas de ${courseTitle}`)}
				description={inScope === 0 ? undefined : <p role="status">{summary}</p>}
				actions={total > 0 && (
					<Button variant="outline" size="sm" onClick={exportMarkdown}>
						<Download /><span>{tr('Export', 'Exportar')} {count(total)} <span className="sr-only">{tr('as Markdown', 'em Markdown')}</span></span>
					</Button>
				)}
			/>
			{totalNotes > 0 && (
				<div className="mb-6 flex flex-wrap items-center gap-2">
					<div role="search" aria-label={tr('Notes', 'Notas')} className="relative min-w-0 flex-1 basis-60 max-lg:basis-full">
						<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
						<Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tr('Search notes or lessons', 'Buscar notas ou aulas')} aria-label={tr('Search notes', 'Buscar notas')} className="pl-9" />
					</div>
					{(courses.length > 1 || courseId !== null) && (
						<Select items={courseItems} value={courseId ?? 'all'} onValueChange={(value) => setParams(value && value !== 'all' ? { course: value } : {})}>
							<SelectTrigger aria-label={tr('Filter by course', 'Filtrar por curso')} className="min-w-0 max-sm:w-full sm:w-56">
								<SelectValue className="truncate" />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>{courseItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup>
							</SelectContent>
						</Select>
					)}
					<FilterGroup label={tr('Group notes', 'Agrupar notas')} value={view} onChange={setView} options={[{ value: 'lesson', label: tr('By lesson', 'Por aula') }, { value: 'date', label: tr('By date', 'Por data') }]} />
					{view === 'lesson' && (
						<Select items={sortItems} value={sort} onValueChange={(value) => { if (value) setSort(value as NoteSort); }}>
							<SelectTrigger aria-label={tr('Sort notes', 'Ordenar notas')} className="ml-auto min-w-0">
								<SelectValue />
							</SelectTrigger>
							<SelectContent align="end">
								<SelectGroup>{sortItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup>
							</SelectContent>
						</Select>
					)}
				</div>
			)}
			{inScope === 0 ? (
				<EmptyState icon={NotebookPen} title={courseId !== null ? tr('No notes in this course yet', 'Ainda não há notas neste curso') : tr('No notes yet', 'Ainda não há notas')} actions={courseId !== null
					? <Link to="/notes" className={buttonVariants({ variant: 'default' })}>{tr('Show notes from all courses', 'Mostrar notas de todos os cursos')}</Link>
					: <ResumeOrBrowse />}>
					{tr('Open any lesson and use Notes to save an idea with a link back to the source.', 'Abra uma aula e use Notas para guardar uma ideia com um link de volta ao trecho.')}
				</EmptyState>
			) : total === 0 ? (
				<EmptyState icon={Search} title={tr('No notes match your search', 'Nenhuma nota corresponde à busca')} actions={<>
					<Button onClick={() => setQuery('')}>{tr('Clear search', 'Limpar busca')}</Button>
					{courseId !== null && <Link to="/notes" className={buttonVariants({ variant: 'outline' })}>{tr('Show notes from all courses', 'Mostrar notas de todos os cursos')}</Link>}
				</>}>
					{tr('The search reads the note, the lesson and the course name.', 'A busca lê a nota, a aula e o nome do curso.')}
				</EmptyState>
			) : (
				<div className="space-y-8">
					{view === 'date' ? (complete ? dayGroups : dayGroups.slice(0, 2)).map(({ day, courses: dayCourses }) => {
						const heading = new Date(`${day}T12:00:00`).toLocaleDateString(getLocale(), { dateStyle: 'full' });
						return (
							<section key={day} aria-label={heading} className="space-y-4 [contain-intrinsic-size:auto_32rem] [content-visibility:auto]">
								<h2 className="border-b border-[var(--study-rule)] pb-2 text-base font-semibold first-letter:uppercase">{heading}</h2>
								{dayCourses.map((course) => (
									<div key={course.id} className="space-y-3">
										<h3 className="flex items-center gap-2.5 text-xs text-muted-foreground"><CourseName id={course.id} title={course.title} /></h3>
										{course.lessons.map((lesson) => (
											<div key={lesson.items[0].note.mediaId}>
												<h4 className="text-sm font-medium text-balance"><LessonName title={lesson.title} location={lesson.location} /></h4>
												<ul className="divide-y divide-[var(--study-rule)]">{lesson.items.map((entry) => renderItem(entry))}</ul>
											</div>
										))}
									</div>
								))}
							</section>
						);
					}) : (complete ? courseSections : courseSections.slice(0, 6)).map((section) => {
						const lessons = section.groups.map((group) => (
							<section key={group.items[0].note.mediaId} aria-label={group.lesson} className="pt-4">
								<h3 className="text-sm font-medium text-balance"><LessonName title={group.lesson} location={group.location} /></h3>
								<ul className="divide-y divide-[var(--study-rule)]">{group.items.map((entry) => renderItem(entry))}</ul>
							</section>
						));
						// A search shows every match, so folding only applies while browsing.
						const open = query.trim() !== '' || !folded.has(section.id);
						return courseId === null ? (
							<section key={section.id} aria-label={section.title} className={cn(open && '[contain-intrinsic-size:auto_32rem] [content-visibility:auto]')}>
								<div className="flex items-center gap-2.5 border-b border-[var(--study-rule)] pb-1.5">
									<h2 className="flex min-w-0 items-center gap-2.5 text-base font-semibold"><CourseName id={section.id} title={section.title} /></h2>
									<span className="shrink-0 text-xs text-muted-foreground">{count(section.count)}</span>
									{query.trim() === '' && <Button type="button" variant="ghost" size="xs" className="ml-auto text-muted-foreground aria-expanded:bg-transparent" aria-expanded={open} onClick={() => setFolded((current) => { const next = new Set(current); if (!next.delete(section.id)) next.add(section.id); return next; })}>
										{open ? tr('Hide', 'Ocultar') : tr('Show', 'Mostrar')}<span className="sr-only"> {section.title}</span><ChevronDown aria-hidden="true" className={cn('transition-transform', open && 'rotate-180')} />
									</Button>}
								</div>
								{open && lessons}
							</section>
						) : <div key={section.id} className="space-y-2">{lessons}</div>;
					})}
				</div>
			)}
		</div>
	);
}
