import { PageSkeleton } from '@/components/skeleton';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowUpRight, ChevronDown, Download, NotebookPen, Play, Search } from 'lucide-react';
import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { GONE } from '@/components/course-picker';
import { EmptyState, ResumeOrBrowse } from '@/components/empty-state';
import { ConfirmDelete } from '@/components/confirm-delete';
import { Markdown } from '@/components/markdown';
import { NoteEditor } from '@/components/note-editor';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useLocale } from '@/hooks/use-locale';
import { displayLessonTitle } from '@/lib/catalog';
import { getLocale, tr } from '@/lib/i18n';
import { findLessonPdf } from '@/lib/pdf';
import { studySyncSupported } from '@/lib/player';
import { findLessonLocation, href, type LessonLocation } from '@/lib/router';
import { dayKey, formatNotePosition, notesThisWeek, notesToMarkdown } from '@/lib/notes-export';
import { normalizeForSearch } from '@/lib/search';
import { transport, type StudyNote } from '@/lib/transport';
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
	const [editing, setEditing] = useState<{ id: string; content: string } | null>(null);
	const [deleting, setDeleting] = useState<StudyNote | null>(null);
	const editForm = useRef<HTMLFormElement>(null);
	const editTrigger = useRef<HTMLElement>(null);
	const closeEdit = (noteId: string) => {
		if (editing?.id !== noteId) return;
		const active = document.activeElement;
		if (active === document.body || editForm.current?.contains(active)) editTrigger.current?.focus();
		setEditing(null);
	};
	const refresh = () => client.invalidateQueries({ queryKey: ['notes'] });
	const update = useMutation({ mutationFn: ({ id, content }: { id: string; content: string }) => transport.updateNote(id, content), onSuccess: (_, note) => { closeEdit(note.id); return refresh(); } });
	const remove = useMutation({ mutationFn: (id: string) => transport.deleteNote(id), onSuccess: () => { setDeleting(null); return refresh(); } });

	const { groups, matches, courseTitle, courses, inScope, totalNotes } = useMemo(() => {
		const needle = normalizeForSearch(query.trim());
		const entries: Entry[] = (notes.data ?? []).map((note) => ({ note, location: findLessonLocation(catalog.data ?? null, note.mediaId) }));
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
	}, [notes.data, catalog.data, query, courseId, sort]);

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
	const isFiltered = courseId !== null || query.trim().length > 0;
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
	const weekCount = notesThisWeek(matches.map(({ note }) => note));
	const exportMarkdown = () => {
		const rows = matches.map(({ note, location }) => ({ course: location?.courseTitle ?? goneTitle(), lesson: location?.lesson.title ?? note.relativePath ?? tr('Unknown lesson', 'Aula desconhecida'), positionSeconds: note.positionSeconds, positionLabel: formatNotePosition(note.positionSeconds, isPdfNote(location)), updatedAt: note.updatedAt, content: note.content }));
		const url = URL.createObjectURL(new Blob([notesToMarkdown(rows)], { type: 'text/markdown;charset=utf-8' }));
		const link = document.createElement('a');
		link.href = url;
		link.download = `learnvault-notes-${courseTitle.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'course'}.md`;
		link.click();
		URL.revokeObjectURL(url);
	};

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
		return <li key={note.noteId} className="group grid grid-cols-[4.75rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1 py-4 xl:grid-cols-[4.75rem_minmax(0,1fr)_auto] xl:gap-x-4">
			<div className="shrink-0 pt-px">
					{location ? (
						<Link to={href('course', location.courseId, location.lesson.path, position).replace(/^#/, '')} aria-label={pdf ? `${location.lesson.title} · ${positionLabel}` : tr(`Open ${location.lesson.title} at ${positionLabel}`, `Abrir ${location.lesson.title} em ${positionLabel}`)} className="relative inline-flex items-center gap-1 rounded-md bg-ink-blue-soft px-2 py-0.5 font-mono text-[11.5px] font-medium tabular-nums text-ink-blue-text after:absolute after:-inset-x-1 after:-inset-y-3 after:content-[''] hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
							{!pdf && <Play className="size-2.5" aria-hidden="true" />}{positionLabel}
						</Link>
					) : (
						<span className="inline-flex items-center rounded-md border border-border px-2 py-0.5 font-mono text-[11.5px] font-medium tabular-nums text-muted-foreground">{positionLabel}</span>
					)}
			</div>
			<div className="min-w-0 space-y-1">
				{editing?.id === note.noteId ? (
					<form ref={editForm} className="space-y-2" onSubmit={(event) => { event.preventDefault(); if (!update.isPending && editing.content.trim()) update.mutate({ id: editing.id, content: editing.content.trim() }); }}>
						<label htmlFor={`edit-${note.noteId}`} className="sr-only">{tr('Note text', 'Texto da nota')}</label>
						<NoteEditor id={`edit-${note.noteId}`} focusOnOpen rows={3} value={editing.content} onChange={(content) => setEditing({ ...editing, content })} />
						<div className="flex justify-end gap-2">
							<Button type="button" variant="outline" onClick={() => closeEdit(note.noteId)} disabled={update.isPending}>{tr('Cancel', 'Cancelar')}</Button>
							<Button type="submit" disabled={update.isPending || !editing.content.trim()}>{tr('Save', 'Salvar')}</Button>
						</div>
					</form>
				) : (
					<Markdown text={note.content} className="max-w-[68ch] font-reading text-[15px] leading-[1.6] text-ink-blue-text" />
				)}
			</div>
			<div className="col-start-2 flex flex-wrap items-center gap-x-2 text-[12.5px] text-muted-foreground xl:col-start-auto">
				<time dateTime={new Date(note.updatedAt * 1000).toISOString()} title={longDate.format(note.updatedAt * 1000)} className="whitespace-nowrap tabular-nums">{relativeDay(note.updatedAt)}</time>
				{/* Hidden until the row is hovered or focused; still in the tab order, and always shown on touch. */}
				<span className="inline-flex items-center gap-x-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
					<Button variant="ghost" size="xs" className="min-w-11 px-1.5 text-[12.5px] font-medium text-muted-foreground hover:text-foreground" onClick={(event) => {
						editTrigger.current = event.currentTarget;
						setEditing({ id: note.noteId, content: note.content });
					}} aria-label={tr('Edit note', 'Editar nota')}>{tr('Edit', 'Editar')}</Button>
					<Button variant="ghost" size="xs" className="min-w-11 px-1.5 text-[12.5px] font-medium text-muted-foreground hover:text-destructive" disabled={remove.isPending} onClick={() => setDeleting(note)} aria-label={tr('Delete note', 'Excluir nota')}>{tr('Delete', 'Excluir')}</Button>
				</span>
			</div>
		</li>;
	};

	return (
		<div className="space-y-8">
			{courseId !== null && <Link to="/notes" className="inline-flex min-h-11 items-center gap-1.5 rounded-md text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"><ArrowLeft className="size-4" aria-hidden="true" />{tr('All notes', 'Todas as notas')}</Link>}
			<PageHeader
				icon={NotebookPen}
				title={courseId === null ? tr('Notes', 'Notas') : tr(`${courseTitle} notes`, `Notas de ${courseTitle}`)}
				description={totalNotes === 0 ? undefined : <span className="inline-flex flex-wrap gap-x-4 gap-y-1"><span>{courseId === null ? tr(`${total} ${total === 1 ? 'note' : 'notes'} across ${courses.length} ${courses.length === 1 ? 'course' : 'courses'}`, `${total} ${total === 1 ? 'nota' : 'notas'} em ${courses.length} ${courses.length === 1 ? 'curso' : 'cursos'}`) : tr(`${total} ${total === 1 ? 'note' : 'notes'} in this course`, `${total} ${total === 1 ? 'nota' : 'notas'} neste curso`)}</span><span>{tr(`${groups.length} ${groups.length === 1 ? 'lesson' : 'lessons'}`, `${groups.length} ${groups.length === 1 ? 'aula' : 'aulas'}`)}</span>{weekCount > 0 && <span>{tr(`${weekCount} this week`, `${weekCount} nesta semana`)}</span>}</span>}
				actions={matches.length > 0 ? (
					<Button variant="ghost" className="text-muted-foreground" onClick={exportMarkdown}>
						<Download />
						{isFiltered
							? tr(`Export ${total} filtered ${total === 1 ? 'note' : 'notes'} as Markdown`, `Exportar ${total} ${total === 1 ? 'nota filtrada' : 'notas filtradas'} em Markdown`)
							: total === 1
								? tr('Export 1 note as Markdown', 'Exportar 1 nota em Markdown')
								: tr(`Export all ${total} notes as Markdown`, `Exportar todas as ${total} notas em Markdown`)}
					</Button>
				) : undefined}
			/>
			<div className="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)] lg:items-start">
				{courses.length > 0 && (
					<nav aria-label={tr('Courses', 'Cursos')} className="hidden flex-col gap-0.5 lg:flex">
						<Link to="/notes" aria-current={courseId === null ? 'page' : undefined} className={cn('flex h-[34px] items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] text-secondary-foreground hover:bg-[var(--segment)]', courseId === null && 'bg-card font-medium text-foreground shadow-[0_0_0_1px_var(--border)]')}>{tr('All courses', 'Todos os cursos')}<span className="ml-auto font-mono font-normal text-muted-foreground">{totalNotes}</span></Link>
						{courses.map((course) => (
							<Link key={course.id} to={`/notes?course=${encodeURIComponent(course.id)}`} aria-current={courseId === course.id ? 'page' : undefined} className={cn('flex h-[34px] items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] text-secondary-foreground hover:bg-[var(--segment)]', courseId === course.id && 'bg-card font-medium text-foreground shadow-[0_0_0_1px_var(--border)]')}>
								<span aria-hidden="true" className="h-[18px] w-1.5 rounded-sm bg-[#45505C]" /><span className="min-w-0 flex-1 truncate">{course.title}</span><span className="font-mono font-normal text-muted-foreground">{course.count}</span>
							</Link>
						))}
					</nav>
				)}
				<div className="min-w-0 space-y-6">
					{totalNotes > 0 && (
						<div className="flex flex-wrap items-center gap-3">
							<div role="search" aria-label={tr('Notes', 'Notas')} className="relative min-w-0 flex-1 basis-60">
								<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
								<Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tr('Search notes or lessons', 'Buscar notas ou aulas')} aria-label={tr('Search notes', 'Buscar notas')} className="pl-9" />
							</div>
							{courses.length > 1 && (
								<select aria-label={tr('Filter by course', 'Filtrar por curso')} value={courseId ?? ''} onChange={(event) => setParams(event.target.value ? { course: event.target.value } : {})} className="h-11 min-w-0 max-w-full lg:hidden rounded-[var(--radius)] border border-[var(--study-rule)] bg-card px-3 pr-8 text-sm sm:max-w-xs">
									<option value="">{tr('All courses', 'Todos os cursos')}</option>
									{courses.map((course) => <option key={course.id} value={course.id}>{course.title} ({course.count})</option>)}
								</select>
							)}
							<div role="group" aria-label={tr('Group notes', 'Agrupar notas')} className="inline-flex rounded-[var(--radius)] border border-[var(--study-rule)] bg-panel/75 p-0.5">
								<button type="button" aria-pressed={view === 'lesson'} onClick={() => setView('lesson')} className={cn('inline-flex min-h-11 items-center gap-1.5 rounded-[calc(var(--radius)-2px)] px-3 text-sm transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', view === 'lesson' ? 'bg-card font-semibold text-foreground shadow-2xs' : 'font-medium text-muted-foreground hover:text-foreground')}>{tr('By lesson', 'Por aula')}</button>
								<button type="button" aria-pressed={view === 'date'} onClick={() => setView('date')} className={cn('inline-flex min-h-11 items-center gap-1.5 rounded-[calc(var(--radius)-2px)] px-3 text-sm transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', view === 'date' ? 'bg-card font-semibold text-foreground shadow-2xs' : 'font-medium text-muted-foreground hover:text-foreground')}>{tr('By date', 'Por data')}</button>
							</div>
							{view === 'lesson' && (
								<Select items={sortItems} value={sort} onValueChange={(value) => { if (value) setSort(value as NoteSort); }}>
									<SelectTrigger aria-label={tr('Sort notes', 'Ordenar notas')} className="ms-auto min-w-0 max-w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent align="end">
										<SelectGroup>{sortItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup>
									</SelectContent>
								</Select>
							)}
						</div>
					)}
					{(update.error || remove.error) && <p role="alert" className="text-sm text-destructive">{(update.error ?? remove.error)?.message}</p>}
					{notes.isPending ? (
						<PageSkeleton label={tr('Loading notes…', 'Carregando notas…')} />
					) : inScope === 0 ? (
						<EmptyState icon={NotebookPen} title={courseId !== null ? tr('No notes in this course yet', 'Ainda não há notas neste curso') : tr('No notes yet', 'Ainda não há notas')} actions={courseId !== null
							? <Link to="/notes" className={buttonVariants({ variant: 'default' })}>{tr('Show notes from all courses', 'Mostrar notas de todos os cursos')}</Link>
							: <ResumeOrBrowse />}>
							{tr('Open any lesson and use Notes to save an idea with a link back to the source.', 'Abra uma aula e use Notas para guardar uma ideia com um link de volta ao trecho.')}
						</EmptyState>
					) : groups.length === 0 ? (
						<div role="status" className="space-y-2 text-muted-foreground">
							<p>{tr('No notes match your search.', 'Nenhuma nota corresponde à busca.')}</p>
							{courseId !== null && <Link to="/notes" className="inline-flex min-h-11 items-center rounded-md font-medium text-foreground underline underline-offset-4 hover:no-underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{tr('Show notes from all courses', 'Mostrar notas de todos os cursos')}</Link>}
						</div>
					) : view === 'date' ? (
						dayGroups.map(({ day, courses: dayCourses }) => (
							<section key={day} aria-label={day}>
								<div className="space-y-4">
									<h2 className="text-[15px] font-semibold">{new Date(`${day}T12:00:00`).toLocaleDateString(getLocale(), { dateStyle: 'full' })}</h2>
									<div className="space-y-4">
										{dayCourses.map((course) => (
											<div key={course.id} className="space-y-3 border-t pt-3 first:border-t-0 first:pt-0">
												<h3 className="text-[15px] font-semibold">{course.title}</h3>
												{course.lessons.map((lesson) => (
													<div key={lesson.items[0].note.mediaId} className="space-y-1">
														<div className="flex flex-wrap items-baseline justify-between gap-2">
															<h4 className="text-[15px] font-medium text-balance">{lesson.title}</h4>
															{lesson.location && <Link to={href('course', lesson.location.courseId, lesson.location.lesson.path).replace(/^#/, '')} className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'text-muted-foreground')}>{tr('Open lesson', 'Abrir aula')}<ArrowUpRight aria-hidden="true" /></Link>}
														</div>
														<ul className="divide-y">{lesson.items.map((entry) => renderItem(entry))}</ul>
													</div>
												))}
											</div>
										))}
									</div>
								</div>
							</section>
						))
					) : (
						(complete ? courseSections : courseSections.slice(0, 6)).map((section) => {
							const lessons = section.groups.map((group) => (
								<section key={group.items[0].note.mediaId} aria-label={group.lesson} className="pt-4">
									<div className="flex flex-wrap items-baseline justify-between gap-2">
										<h3 className="text-[15px] font-medium text-balance">{group.lesson}<span className="ml-2.5 text-xs font-normal text-muted-foreground tabular-nums">{tr(`${group.items.length} ${group.items.length === 1 ? 'note' : 'notes'}`, `${group.items.length} ${group.items.length === 1 ? 'nota' : 'notas'}`)}</span></h3>
										{group.location && <Link to={href('course', group.location.courseId, group.location.lesson.path).replace(/^#/, '')} className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'text-muted-foreground')}>{tr('Open lesson', 'Abrir aula')}<ArrowUpRight aria-hidden="true" /></Link>}
									</div>
									<ul className="divide-y divide-[var(--study-rule)]">{group.items.map((entry) => renderItem(entry))}</ul>
								</section>
							));
							// A search shows every match, so folding only applies while browsing.
							const open = query.trim() !== '' || !folded.has(section.id);
							return courseId === null ? (
								<section key={section.id} aria-label={section.title} className={cn('overflow-hidden rounded-[14px] border border-border bg-card px-5', open && 'pb-4 [contain-intrinsic-size:auto_32rem] [content-visibility:auto]')}>
									<div className={cn('-mx-5 flex items-center gap-3 px-5 py-3.5', open && 'border-b border-border')}>
										<h2 className="min-w-0 font-heading text-lg font-medium text-balance">{section.title}<span className="ml-3 text-sm font-normal text-muted-foreground tabular-nums">{tr(`${section.count} ${section.count === 1 ? 'note' : 'notes'}`, `${section.count} ${section.count === 1 ? 'nota' : 'notas'}`)}</span></h2>
										<Button type="button" variant="ghost" size="sm" className="ms-auto text-muted-foreground aria-expanded:bg-transparent" aria-expanded={open} disabled={query.trim() !== ''} onClick={() => setFolded((current) => { const next = new Set(current); if (!next.delete(section.id)) next.add(section.id); return next; })}>
											{open ? tr('Hide', 'Ocultar') : tr('Show', 'Mostrar')}<span className="sr-only"> {section.title}</span><ChevronDown aria-hidden="true" className={cn('transition-transform', open && 'rotate-180')} />
										</Button>
									</div>
									{open && lessons}
								</section>
							) : <div key={section.id}>{lessons}</div>;
						})
					)}
				</div>
			</div>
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
