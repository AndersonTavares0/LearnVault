import { PageSkeleton } from '@/components/skeleton';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Download, MoreHorizontal, NotebookPen, Play, Search } from 'lucide-react';
import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useBookmarks, useCatalog, useNotes, usePdfAnnotations } from '@/app/data';
import { PageHeader } from '@/app/shell';
import { CardFields } from '@/components/card-fields';
import { GONE } from '@/components/course-picker';
import { EmptyState, ResumeOrBrowse } from '@/components/empty-state';
import { FilterGroup } from '@/components/filter-group';
import { Markdown } from '@/components/markdown';
import { NoteEditor } from '@/components/note-editor';
import { useDraft } from '@/components/player/study-drafts';
import { QueryFailure } from '@/components/query-failure';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { showToast } from '@/components/ui/toaster';
import { useLocale } from '@/hooks/use-locale';
import { extractClozeAnswers } from '@/lib/cards';
import { displayLessonTitle } from '@/lib/catalog';
import { coverIndex } from '@/lib/cover';
import { getLocale, tr } from '@/lib/i18n';
import { dayKey, formatNotePosition, notesToMarkdown } from '@/lib/notes-export';
import { findLessonPdf, PDF_MARK_COLORS } from '@/lib/pdf';
import { studySyncSupported } from '@/lib/player';
import { findLessonLocation, href, type LessonLocation } from '@/lib/router';
import { normalizeForSearch } from '@/lib/search';
import { transport, type Flashcard, type MediaBookmark, type PdfAnnotation, type PdfAnnotationColor, type StudyNote } from '@/lib/transport';
import { deleteWithUndo } from '@/lib/undo';
import { cn } from '@/lib/utils';

type EntryKind = 'note' | 'highlight' | 'timestamp';
type TypeFilter = 'all' | EntryKind;
type NoteSort = 'recent' | 'oldest' | 'title';
type NoteView = 'lesson' | 'date';

type Entry = {
	id: string;
	kind: EntryKind;
	mediaId: string;
	positionSeconds: number;
	updatedAt: number;
	text: string;
	quote?: string;
	comment?: string;
	color?: PdfAnnotationColor;
	relativePath?: string;
	location: LessonLocation | null;
};

/** Both list_all_pdf_annotations and list_all_media_bookmarks stop at 100 rows in core. */
const LIST_CEILING = 100;

const goneTitle = () => tr('Lessons no longer in the library', 'Aulas que não estão mais na biblioteca');
const entryCourse = (location: LessonLocation | null) => location?.courseId ?? GONE;
const entryTitle = (entry: Entry) => entry.location
	? displayLessonTitle(entry.location.lesson.title, entry.location.moduleTitle)
	: entry.relativePath ?? tr('Unknown lesson', 'Aula desconhecida');
const markColorName = (color: PdfAnnotationColor) => ({ yellow: tr('Yellow', 'Amarelo'), green: tr('Gray', 'Cinza'), blue: tr('Blue', 'Azul'), pink: tr('Pink', 'Rosa') })[color];

/** "today", "yesterday", then a short date; the full date stays in the tooltip. */
function dayFormatter(): (seconds: number) => string {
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

const isPdfLesson = (location: LessonLocation | null) => Boolean(location && findLessonPdf(location.lesson));

function joinList(parts: string[]): string {
	if (parts.length <= 1) return parts[0] ?? '';
	const and = tr(' and ', ' e ');
	return `${parts.slice(0, -1).join(', ')}${and}${parts[parts.length - 1]}`;
}

/** Accent-insensitive match highlighting using pure React elements (never HTML). */
function HighlightText({ text, needle }: { text: string; needle: string }) {
	if (!needle) return <>{text}</>;
	// Map each normalized character back to its original string index so accented letters match accurately.
	let normalized = '';
	const indexMap: number[] = [];
	for (let i = 0; i < text.length; i += 1) {
		const chunk = normalizeForSearch(text[i]);
		for (let j = 0; j < chunk.length; j += 1) {
			normalized += chunk[j];
			indexMap.push(i);
		}
	}
	const ranges: [number, number][] = [];
	let from = 0;
	while (from < normalized.length) {
		const at = normalized.indexOf(needle, from);
		if (at === -1) break;
		const start = indexMap[at];
		const end = (indexMap[at + needle.length - 1] ?? start) + 1;
		ranges.push([start, end]);
		from = at + needle.length;
	}
	if (ranges.length === 0) return <>{text}</>;
	const nodes: React.ReactNode[] = [];
	let cursor = 0;
	ranges.forEach(([start, end], idx) => {
		if (start > cursor) nodes.push(<Fragment key={`t-${idx}`}>{text.slice(cursor, start)}</Fragment>);
		nodes.push(<mark key={`m-${idx}`} className="rounded-xs bg-brand-tint px-0.5 text-foreground">{text.slice(start, end)}</mark>);
		cursor = end;
	});
	if (cursor < text.length) nodes.push(<Fragment key="tail">{text.slice(cursor)}</Fragment>);
	return <>{nodes}</>;
}

/** A course heading with its cloth colour; items of lessons that are gone have no course and no colour. */
function CourseName({ id, title }: { id: string; title: string }) {
	return <>{id !== GONE && <span aria-hidden="true" className={`cloth-tick cover-g${coverIndex(id, title)} h-4 w-1.5 shrink-0 rounded-[2px]`} />}<span className="line-clamp-2 min-w-0 text-balance">{title}</span></>;
}

/** The lesson over its items; the title is the way to open it. */
function LessonName({ title, location, needle }: { title: string; location: LessonLocation | null; needle: string }) {
	const label = <HighlightText text={title} needle={needle} />;
	if (!location) return label;
	return <Link to={href('course', location.courseId, location.lesson.path).replace(/^#/, '')} className="rounded-sm underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{label}</Link>;
}

const ROW_ACTION = 'min-h-6 rounded-sm px-1.5 underline decoration-[var(--border-strong)] underline-offset-4 touch:min-h-11 touch:min-w-11 hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';
const CHIP = 'relative inline-flex items-center gap-1 rounded-md px-1.5 py-px text-xs font-medium';

/** Notes holds everything the learner marked: notes, PDF highlights, and video/audio timestamps. */
export function NotesPage() {
	useLocale();
	const notes = useNotes();
	const annotations = usePdfAnnotations('all');
	const bookmarks = useBookmarks('all');
	const catalog = useCatalog();
	if (!studySyncSupported) return <PageHeader icon={NotebookPen} title={tr('Notes', 'Notas')} description={tr('Study tracking is off on this server.', 'O acompanhamento de estudo está desligado neste servidor.')} />;
	const anyPending = notes.isPending || annotations.isPending || bookmarks.isPending;
	const hasAnyData = (notes.data?.length ?? 0) > 0 || (annotations.data?.length ?? 0) > 0 || (bookmarks.data?.length ?? 0) > 0;
	// Wait for the catalog and until either some items arrive or every source has settled, so "No notes yet" never flashes.
	if (catalog.isPending || (anyPending && !hasAnyData)) return <PageSkeleton label={tr('Loading notes…', 'Carregando notas…')} />;
	if (catalog.isError && !catalog.data) {
		return <QueryFailure page message={tr('Could not load your notebook.', 'Não foi possível carregar seu caderno.')} retry={() => void catalog.refetch()} />;
	}
	if (notes.isError && annotations.isError && bookmarks.isError) {
		return (
			<QueryFailure
				page
				message={tr('Could not load your notebook.', 'Não foi possível carregar seu caderno.')}
				retry={() => { void notes.refetch(); void annotations.refetch(); void bookmarks.refetch(); }}
			/>
		);
	}
	return <Notebook notesQuery={notes} annotationsQuery={annotations} bookmarksQuery={bookmarks} />;
}

/**
 * Unified notebook of notes, highlights, and timestamps, grouped by lesson or date,
 * with URL-persisted filters, match highlighting, inline editing, card creation, and Undo deletion.
 */
function Notebook({
	notesQuery,
	annotationsQuery,
	bookmarksQuery
}: {
	notesQuery: ReturnType<typeof useNotes>;
	annotationsQuery: { data?: PdfAnnotation[]; isPending: boolean; isError: boolean; refetch: () => Promise<unknown> };
	bookmarksQuery: { data?: MediaBookmark[]; isPending: boolean; isError: boolean; refetch: () => Promise<unknown> };
}) {
	const [params, setParams] = useSearchParams();
	const navigate = useNavigate();
	const catalog = useCatalog();
	const client = useQueryClient();

	const courseId = params.get('course');
	const query = params.get('q') ?? '';
	const [queryText, setQueryText] = useState(query);
	const sentQuery = useRef(query);
	useEffect(() => {
		if (query !== sentQuery.current) {
			sentQuery.current = query;
			setQueryText(query);
		}
	}, [query]);
	const rawType = params.get('type');
	const typeFilter: TypeFilter = rawType === 'note' || rawType === 'highlight' || rawType === 'timestamp' ? rawType : 'all';
	const view: NoteView = params.get('view') === 'date' ? 'date' : 'lesson';
	const rawSort = params.get('sort');
	const sort: NoteSort = rawSort === 'oldest' || rawSort === 'title' ? rawSort : 'recent';

	const updateParams = (patch: Record<string, string | null>) => {
		const next = new URLSearchParams(params);
		for (const [k, v] of Object.entries(patch)) {
			if (!v) next.delete(k);
			else next.set(k, v);
		}
		setParams(next, { replace: true });
	};

	const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
	const [editing, setEditing] = useDraft<{ id: string; kind: 'note' | 'highlight'; content: string } | null>('edit:notes', null);
	const [cardTarget, setCardTarget] = useState<Entry | null>(null);
	const editForm = useRef<HTMLFormElement>(null);

	const closeEdit = (entryId: string) => {
		if (editing?.id !== entryId) return;
		const active = document.activeElement;
		const returnFocus = active === document.body || editForm.current?.contains(active);
		flushSync(() => setEditing(null));
		if (returnFocus) {
			const editButton = document.getElementById(`edit-button-${entryId}`);
			const narrow = typeof window.matchMedia === 'function' && !window.matchMedia('(min-width: 640px)').matches;
			const useEdit = Boolean(editButton) && !narrow && editButton?.checkVisibility?.() !== false;
			(useEdit ? editButton : (document.getElementById(`actions-button-${entryId}`) ?? editButton))?.focus();
		}
	};

	const updateNote = useMutation({
		mutationFn: ({ id, content }: { id: string; content: string }) => transport.updateNote(id, content),
		onSuccess: (_, item) => {
			closeEdit(item.id);
			return client.invalidateQueries({ queryKey: ['notes'] });
		}
	});
	const updateAnnotation = useMutation({
		mutationFn: ({ id, content }: { id: string; content: string }) => transport.updatePdfAnnotation(id, { content }),
		onSuccess: (_, item) => {
			closeEdit(item.id);
			return client.invalidateQueries({ queryKey: ['pdf-annotations'] });
		}
	});

	const deleteEntry = (entry: Entry) => {
		const { id, kind, mediaId } = entry;
		if (kind === 'note') {
			deleteWithUndo({
				ids: [id],
				text: tr('Note deleted', 'Nota excluída'),
				failureText: tr('Could not delete the note. It is back in the list.', 'Não foi possível excluir a nota. Ela voltou para a lista.'),
				commit: async (options) => {
					await (options?.unloading ? transport.deleteNote(id, { keepalive: true }) : transport.deleteNote(id));
					client.setQueryData<StudyNote[]>(['notes'], (list = []) => list.filter((item) => item.noteId !== id));
					client.setQueryData<StudyNote[]>(['notes', mediaId], (list) => list?.filter((item) => item.noteId !== id));
					void client.invalidateQueries({ queryKey: ['notes'] });
					void client.invalidateQueries({ queryKey: ['search'] });
				}
			});
		} else if (kind === 'highlight') {
			deleteWithUndo({
				ids: [id],
				text: tr('Highlight deleted', 'Destaque excluído'),
				failureText: tr('Could not delete the highlight. It is back in the list.', 'Não foi possível excluir o destaque. Ele voltou para a lista.'),
				commit: async (options) => {
					await (options?.unloading ? transport.deletePdfAnnotation(id, { keepalive: true }) : transport.deletePdfAnnotation(id));
					client.setQueryData<PdfAnnotation[]>(['pdf-annotations', 'all'], (list = []) => list.filter((item) => item.annotationId !== id));
					client.setQueryData<PdfAnnotation[]>(['pdf-annotations', mediaId], (list) => list?.filter((item) => item.annotationId !== id));
					void client.invalidateQueries({ queryKey: ['pdf-annotations'] });
					void client.invalidateQueries({ queryKey: ['search'] });
				}
			});
		} else {
			deleteWithUndo({
				ids: [id],
				text: tr('Timestamp deleted', 'Marcador excluído'),
				failureText: tr('Could not delete the timestamp. It is back in the list.', 'Não foi possível excluir o marcador. Ele voltou para a lista.'),
				commit: async (options) => {
					await (options?.unloading ? transport.deleteBookmark(id, { keepalive: true }) : transport.deleteBookmark(id));
					client.setQueryData<MediaBookmark[]>(['bookmarks', 'all'], (list = []) => list.filter((item) => item.bookmarkId !== id));
					client.setQueryData<MediaBookmark[]>(['bookmarks', mediaId], (list) => list?.filter((item) => item.bookmarkId !== id));
					void client.invalidateQueries({ queryKey: ['bookmarks'] });
					void client.invalidateQueries({ queryKey: ['search'] });
				}
			});
		}
	};

	const copyText = (text: string) => {
		if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text).catch(() => {});
		showToast({ text: tr('Copied', 'Copiado') });
	};

	const needle = normalizeForSearch(queryText.trim());

	const { groups, matches, courseTitle, courses, inScope, totalAll, typeCounts } = useMemo(() => {
		const loc = (mediaId: string) => findLessonLocation(catalog.data ?? null, mediaId);
		const allEntries: Entry[] = [
			...(notesQuery.data ?? []).map((note): Entry => ({
				id: note.noteId,
				kind: 'note',
				mediaId: note.mediaId,
				positionSeconds: note.positionSeconds,
				updatedAt: note.updatedAt,
				text: note.content,
				relativePath: note.relativePath,
				location: loc(note.mediaId)
			})),
			...(annotationsQuery.data ?? []).map((ann): Entry => ({
				id: ann.annotationId,
				kind: 'highlight',
				mediaId: ann.mediaId,
				positionSeconds: ann.page,
				updatedAt: ann.updatedAt,
				text: [ann.quote, ann.content].filter(Boolean).join('\n\n'),
				quote: ann.quote,
				comment: ann.content,
				color: ann.color,
				location: loc(ann.mediaId)
			})),
			...(bookmarksQuery.data ?? []).map((bm): Entry => ({
				id: bm.bookmarkId,
				kind: 'timestamp',
				mediaId: bm.mediaId,
				positionSeconds: bm.positionSeconds,
				updatedAt: bm.createdAt,
				text: bm.label,
				location: loc(bm.mediaId)
			}))
		];

		const named = new Map<string, { title: string; count: number }>();
		for (const entry of allEntries) {
			const id = entryCourse(entry.location);
			named.set(id, { title: entry.location?.courseTitle ?? goneTitle(), count: (named.get(id)?.count ?? 0) + 1 });
		}
		const courses = [...named].map(([id, value]) => ({ id, ...value })).sort((a, b) => a.title.localeCompare(b.title, getLocale()));
		const courseTitle = courseId === null ? tr('All courses', 'Todos os cursos') : named.get(courseId)?.title ?? (courseId === GONE ? goneTitle() : (catalog.data?.nodes ?? []).find((node) => node.courseId === courseId)?.title ?? courseId);
		const scoped = allEntries.filter((entry) => courseId === null || entryCourse(entry.location) === courseId);
		const typeCounts: Record<TypeFilter, number> = {
			all: scoped.length,
			note: scoped.filter((e) => e.kind === 'note').length,
			highlight: scoped.filter((e) => e.kind === 'highlight').length,
			timestamp: scoped.filter((e) => e.kind === 'timestamp').length
		};
		const matches = scoped.filter((entry) =>
			(typeFilter === 'all' || entry.kind === typeFilter) &&
			(!needle || [entry.text, entry.location?.courseTitle, entryTitle(entry), entry.relativePath].some((t) => t && normalizeForSearch(t).includes(needle)))
		);
		const byLesson = new Map<string, { lesson: string; location: LessonLocation | null; updatedAt: number; items: Entry[] }>();
		for (const entry of matches) {
			const group = byLesson.get(entry.mediaId) ?? { lesson: entryTitle(entry), location: entry.location, updatedAt: 0, items: [] };
			group.items.push(entry);
			group.updatedAt = Math.max(group.updatedAt, entry.updatedAt);
			byLesson.set(entry.mediaId, group);
		}
		const groups = [...byLesson.values()].sort((a, b) => sort === 'title' ? a.lesson.localeCompare(b.lesson, getLocale(), { numeric: true }) : sort === 'oldest' ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt);
		for (const group of groups) group.items.sort((a, b) => a.positionSeconds - b.positionSeconds);
		return { groups, matches, courseTitle, courses, inScope: scoped.length, totalAll: allEntries.length, typeCounts };
	}, [notesQuery.data, annotationsQuery.data, bookmarksQuery.data, catalog.data, needle, courseId, typeFilter, sort]);

	const courseSections = useMemo(() => {
		const sections = new Map<string, { id: string; title: string; count: number; groups: typeof groups }>();
		for (const group of groups) {
			const id = entryCourse(group.location);
			const section = sections.get(id) ?? { id, title: group.location?.courseTitle ?? goneTitle(), count: 0, groups: [] };
			section.count += group.items.length;
			section.groups.push(group);
			sections.set(id, section);
		}
		return [...sections.values()];
	}, [groups]);

	const complete = useDeferredValue(true, false);
	const total = matches.length;

	const dayGroups = useMemo(() => {
		const days = [...new Set(matches.map((entry) => dayKey(entry.updatedAt)))].sort().reverse();
		return days.map((day) => {
			const items = matches.filter((entry) => dayKey(entry.updatedAt) === day).sort((a, b) => b.updatedAt - a.updatedAt);
			const byCourse = new Map<string, { id: string; title: string; lessons: Map<string, { title: string; location: LessonLocation | null; items: Entry[] }> }>();
			for (const entry of items) {
				const cId = entryCourse(entry.location);
				const cTitle = entry.location?.courseTitle ?? goneTitle();
				const course = byCourse.get(cId) ?? { id: cId, title: cTitle, lessons: new Map() };
				const lKey = entry.mediaId;
				const lTitle = entryTitle(entry);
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
		const rows = matches.map((entry) => {
			const pdf = entry.kind === 'highlight' || isPdfLesson(entry.location);
			const content = entry.kind === 'highlight' && entry.quote
				? `> ${entry.quote}${entry.comment ? `\n\n${entry.comment}` : ''}`
				: entry.text;
			return {
				course: entry.location?.courseTitle ?? goneTitle(),
				lesson: entry.location?.lesson.title ?? entry.relativePath ?? tr('Unknown lesson', 'Aula desconhecida'),
				positionSeconds: entry.positionSeconds,
				positionLabel: formatNotePosition(entry.positionSeconds, pdf),
				updatedAt: entry.updatedAt,
				content
			};
		});
		const url = URL.createObjectURL(new Blob([notesToMarkdown(rows)], { type: 'text/markdown;charset=utf-8' }));
		const link = document.createElement('a');
		link.href = url;
		link.download = `learnvault-notes-${courseTitle.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'course'}.md`;
		link.click();
		URL.revokeObjectURL(url);
	};

	const countNote = (value: number) => tr(`${value} ${value === 1 ? 'note' : 'notes'}`, `${value} ${value === 1 ? 'nota' : 'notas'}`);
	const countHighlight = (value: number) => tr(`${value} ${value === 1 ? 'highlight' : 'highlights'}`, `${value} ${value === 1 ? 'destaque' : 'destaques'}`);
	const countTimestamp = (value: number) => tr(`${value} ${value === 1 ? 'timestamp' : 'timestamps'}`, `${value} ${value === 1 ? 'marcador' : 'marcadores'}`);
	const countItems = (value: number) => (typeCounts.highlight === 0 && typeCounts.timestamp === 0) ? countNote(value) : tr(`${value} ${value === 1 ? 'item' : 'items'}`, `${value} ${value === 1 ? 'item' : 'itens'}`);

	const courseCount = courses.filter((course) => course.id !== GONE).length;
	const breakdownParts = [
		typeCounts.note > 0 ? countNote(typeCounts.note) : '',
		typeCounts.highlight > 0 ? countHighlight(typeCounts.highlight) : '',
		typeCounts.timestamp > 0 ? countTimestamp(typeCounts.timestamp) : ''
	].filter(Boolean);
	const breakdown = joinList(breakdownParts) || countNote(0);
	const summary = queryText.trim() || typeFilter !== 'all'
		? tr(`${total} of ${countItems(inScope)}`, `${total} de ${countItems(inScope)}`)
		: courseId === null && courseCount > 0
			? tr(`${breakdown} in ${courseCount} ${courseCount === 1 ? 'course' : 'courses'}`, `${breakdown} em ${courseCount} ${courseCount === 1 ? 'curso' : 'cursos'}`)
			: breakdown;

	const courseItems = [{ value: 'all', label: tr('All courses', 'Todos os cursos') }, ...courses.map((course) => ({ value: course.id, label: `${course.title} (${course.count})` })), ...(courseId !== null && inScope === 0 ? [{ value: courseId, label: courseTitle }] : [])];
	const sortItems = [
		{ value: 'recent', label: tr('Newest first', 'Mais recentes') },
		{ value: 'oldest', label: tr('Oldest first', 'Mais antigas') },
		{ value: 'title', label: tr('Lesson title', 'Título da aula') }
	];
	const typeTabs: [TypeFilter, string][] = [
		['all', tr('All', 'Tudo')],
		['note', tr('Notes', 'Notas')],
		['highlight', tr('Highlights', 'Destaques')],
		['timestamp', tr('Timestamps', 'Marcadores')]
	];

	const highlightsCut = (annotationsQuery.data?.length ?? 0) >= LIST_CEILING && (typeFilter === 'all' || typeFilter === 'highlight');
	const timestampsCut = (bookmarksQuery.data?.length ?? 0) >= LIST_CEILING && (typeFilter === 'all' || typeFilter === 'timestamp');
	const cutNotice = highlightsCut && timestampsCut
		? tr(`Showing the ${LIST_CEILING} most recent highlights and ${LIST_CEILING} most recent timestamps.`, `Mostrando os ${LIST_CEILING} destaques mais recentes e os ${LIST_CEILING} marcadores mais recentes.`)
		: highlightsCut
			? tr(`Showing the ${LIST_CEILING} most recent highlights. Open a lesson to see older ones.`, `Mostrando os ${LIST_CEILING} destaques mais recentes. Abra uma aula para ver os mais antigos.`)
			: timestampsCut
				? tr(`Showing the ${LIST_CEILING} most recent timestamps. Open a lesson to see older ones.`, `Mostrando os ${LIST_CEILING} marcadores mais recentes. Abra uma aula para ver os mais antigos.`)
				: '';

	const relativeDay = dayFormatter();
	const longDate = new Intl.DateTimeFormat(getLocale(), { dateStyle: 'long' });
	const editPending = updateNote.isPending || updateAnnotation.isPending;
	const editError = updateNote.error ?? updateAnnotation.error;

	const renderItem = (entry: Entry) => {
		const pdf = entry.kind === 'highlight' || isPdfLesson(entry.location);
		const positionLabel = formatNotePosition(entry.positionSeconds, pdf);
		const position = pdf && entry.positionSeconds === 0 ? null : entry.positionSeconds;
		const lessonHref = entry.location ? href('course', entry.location.courseId, entry.location.lesson.path, position).replace(/^#/, '') : null;
		const canEdit = entry.kind === 'note' || entry.kind === 'highlight';
		const isEditing = editing?.id === entry.id;
		const editLabel = entry.kind === 'note' ? tr('Edit note', 'Editar nota') : tr('Edit highlight', 'Editar destaque');
		const deleteLabel = entry.kind === 'note' ? tr('Delete note', 'Excluir nota') : entry.kind === 'highlight' ? tr('Delete highlight', 'Excluir destaque') : tr('Delete timestamp', 'Excluir marcador');

		return (
			<li key={`${entry.kind}-${entry.id}`} className="group grid grid-cols-[4.25rem_minmax(0,1fr)] gap-x-3 py-3">
				<div>
					{lessonHref && entry.location ? (
						<Link to={lessonHref} aria-label={pdf ? `${entry.location.lesson.title} · ${positionLabel}` : tr(`Open ${entry.location.lesson.title} at ${positionLabel}`, `Abrir ${entry.location.lesson.title} em ${positionLabel}`)} className={cn(CHIP, "bg-ink-blue-soft text-ink-blue-text after:absolute after:-inset-x-1 after:-inset-y-3 after:content-[''] hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none")}>
							{!pdf && <Play className="size-2.5" aria-hidden="true" />}{positionLabel}
						</Link>
					) : <span className={cn(CHIP, 'bg-[var(--segment)] text-muted-foreground')}>{positionLabel}</span>}
				</div>
				{isEditing ? (
					<form
						ref={editForm}
						className="min-w-0 space-y-2"
						onSubmit={(event) => {
							event.preventDefault();
							if (editPending) return;
							if (editing.kind === 'note') {
								if (editing.content.trim()) updateNote.mutate({ id: editing.id, content: editing.content.trim() });
							} else {
								updateAnnotation.mutate({ id: editing.id, content: editing.content.trim() });
							}
						}}
					>
						<label htmlFor={`edit-${entry.id}`} className="sr-only">{tr('Note text', 'Texto da nota')}</label>
						<NoteEditor id={`edit-${entry.id}`} focusOnOpen rows={3} value={editing.content} onChange={(content) => setEditing({ ...editing, content })} />
						{editError && <p role="alert" className="text-sm text-destructive">{editError.message}</p>}
						<div className="flex justify-end gap-2">
							<Button type="button" variant="outline" onClick={() => closeEdit(entry.id)} disabled={editPending}>{tr('Cancel', 'Cancelar')}</Button>
							<Button type="submit" disabled={editPending || (editing.kind === 'note' && !editing.content.trim())}>{editPending ? tr('Saving…', 'Salvando…') : tr('Save', 'Salvar')}</Button>
						</div>
					</form>
				) : (
					<div className="flex min-w-0 items-start gap-2">
						<div className="min-w-0 flex-1">
							{entry.kind === 'highlight' ? (
								<div className="max-w-[68ch] space-y-1.5 text-sm leading-relaxed">
									{entry.quote && (
										<blockquote
											className="border-l-[3px] pl-3"
											style={{ borderLeftColor: entry.color ? PDF_MARK_COLORS[entry.color] : undefined }}
										>
											{entry.color && <span className="sr-only">{markColorName(entry.color)}: </span>}
											<HighlightText text={entry.quote} needle={needle} />
										</blockquote>
									)}
									{entry.comment && (
										<p className="text-muted-foreground"><HighlightText text={entry.comment} needle={needle} /></p>
									)}
								</div>
							) : entry.kind === 'timestamp' ? (
								<p className="max-w-[68ch] text-sm leading-relaxed"><HighlightText text={entry.text} needle={needle} /></p>
							) : needle ? (
								<p className="max-w-[68ch] text-sm leading-relaxed whitespace-pre-wrap"><HighlightText text={entry.text} needle={needle} /></p>
							) : (
								<Markdown text={entry.text} className="max-w-[68ch] text-sm leading-relaxed" />
							)}
							<div className="mt-0.5 flex min-h-6 flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
								<time dateTime={new Date(entry.updatedAt * 1000).toISOString()} title={longDate.format(entry.updatedAt * 1000)} className="mr-1 whitespace-nowrap">{relativeDay(entry.updatedAt)}</time>
								{/* Desktop inline actions appear on hover, focus, or touch (no hover); phones use the single 44px overflow menu. */}
								<span className="hidden gap-x-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 touch:opacity-100 sm:inline-flex">
									{canEdit && (
										<button
											id={`edit-button-${entry.id}`}
											type="button"
											className={cn(ROW_ACTION, 'hover:text-foreground')}
											onClick={() => {
												updateNote.reset();
												updateAnnotation.reset();
												setEditing({ id: entry.id, kind: entry.kind === 'note' ? 'note' : 'highlight', content: entry.kind === 'note' ? entry.text : (entry.comment ?? '') });
											}}
											aria-label={editLabel}
										>
											{tr('Edit', 'Editar')}
										</button>
									)}
									<button type="button" className={cn(ROW_ACTION, 'hover:text-foreground')} onClick={() => setCardTarget(entry)}>{tr('Make a card', 'Criar cartão')}</button>
									<button type="button" className={cn(ROW_ACTION, 'hover:text-foreground')} onClick={() => copyText(entry.text)}>{tr('Copy text', 'Copiar texto')}</button>
									<button type="button" className={cn(ROW_ACTION, 'hover:text-destructive')} onClick={() => deleteEntry(entry)} aria-label={deleteLabel}>{tr('Delete', 'Excluir')}</button>
								</span>
							</div>
						</div>
						<div className="shrink-0 sm:hidden">
							<DropdownMenu>
								<DropdownMenuTrigger render={<Button id={`actions-button-${entry.id}`} type="button" variant="ghost" size="icon" aria-label={tr('Item actions', 'Ações do item')} />}>
									<MoreHorizontal className="size-4" aria-hidden="true" />
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end" className="min-w-44">
									{lessonHref && <DropdownMenuItem onClick={() => void navigate(lessonHref)}>{tr('Open in lesson', 'Abrir na aula')}</DropdownMenuItem>}
									<DropdownMenuItem onClick={() => setCardTarget(entry)}>{tr('Make a card', 'Criar cartão')}</DropdownMenuItem>
									<DropdownMenuItem onClick={() => copyText(entry.text)}>{tr('Copy text', 'Copiar texto')}</DropdownMenuItem>
									{canEdit && (
										<DropdownMenuItem
											onClick={() => {
												updateNote.reset();
												updateAnnotation.reset();
												setEditing({ id: entry.id, kind: entry.kind === 'note' ? 'note' : 'highlight', content: entry.kind === 'note' ? entry.text : (entry.comment ?? '') });
											}}
										>
											{tr('Edit', 'Editar')}
										</DropdownMenuItem>
									)}
									<DropdownMenuSeparator />
									<DropdownMenuItem variant="destructive" onClick={() => deleteEntry(entry)}>{tr('Delete', 'Excluir')}</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</div>
					</div>
				)}
			</li>
		);
	};

	return (
		<div>
			<PageHeader
				icon={NotebookPen}
				title={courseId === null ? tr('Notes', 'Notas') : tr(`${courseTitle} notes`, `Notas de ${courseTitle}`)}
				description={inScope === 0 ? undefined : <p role="status">{summary}</p>}
				actions={total > 0 && (
					<Button variant="outline" size="sm" onClick={exportMarkdown}>
						<Download /><span>{tr('Export', 'Exportar')} {countItems(total)} <span className="sr-only">{tr('as Markdown', 'em Markdown')}</span></span>
					</Button>
				)}
			/>
			{(notesQuery.isError || annotationsQuery.isError || bookmarksQuery.isError) && (
				<div className="mb-4 space-y-2">
					{notesQuery.isError && <QueryFailure message={tr('Could not load your notes.', 'Não foi possível carregar suas notas.')} retry={() => void notesQuery.refetch()} />}
					{annotationsQuery.isError && <QueryFailure message={tr('Could not load your highlights.', 'Não foi possível carregar seus destaques.')} retry={() => void annotationsQuery.refetch()} />}
					{bookmarksQuery.isError && <QueryFailure message={tr('Could not load your timestamps.', 'Não foi possível carregar seus marcadores.')} retry={() => void bookmarksQuery.refetch()} />}
				</div>
			)}
			{totalAll > 0 && (
				<div className="mb-6 flex flex-col gap-3">
					<div className="flex flex-wrap items-center gap-2">
						<div role="search" aria-label={tr('Notes', 'Notas')} className="relative min-w-0 flex-1 basis-60 max-lg:basis-full">
							<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
							<Input type="search" value={queryText} onChange={(event) => { const text = event.target.value; setQueryText(text); sentQuery.current = text; updateParams({ q: text || null }); }} placeholder={tr('Search notes or lessons', 'Buscar notas ou aulas')} aria-label={tr('Search notes', 'Buscar notas')} className="pl-9" />
						</div>
						{(courses.length > 1 || courseId !== null) && (
							<Select items={courseItems} value={courseId ?? 'all'} onValueChange={(value) => updateParams({ course: value && value !== 'all' ? value : null })}>
								<SelectTrigger aria-label={tr('Filter by course', 'Filtrar por curso')} className="min-w-0 max-sm:w-full sm:w-56">
									<SelectValue className="truncate" />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>{courseItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup>
								</SelectContent>
							</Select>
						)}
						<FilterGroup label={tr('Group notes', 'Agrupar notas')} value={view} onChange={(next) => updateParams({ view: next === 'date' ? 'date' : null })} options={[{ value: 'lesson', label: tr('By lesson', 'Por aula') }, { value: 'date', label: tr('By date', 'Por data') }]} />
						{view === 'lesson' && (
							<Select items={sortItems} value={sort} onValueChange={(value) => { if (value) updateParams({ sort: value === 'recent' ? null : value }); }}>
								<SelectTrigger aria-label={tr('Sort notes', 'Ordenar notas')} className="ml-auto min-w-0">
									<SelectValue />
								</SelectTrigger>
								<SelectContent align="end">
									<SelectGroup>{sortItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup>
								</SelectContent>
							</Select>
						)}
					</div>
					<div role="group" aria-label={tr('Item type', 'Tipo de item')} className="-mx-2.5 flex flex-nowrap gap-0.5 overflow-x-auto pb-0.5">
						{typeTabs.map(([id, label]) => (
							<button
								key={id}
								type="button"
								aria-pressed={typeFilter === id}
								onClick={() => updateParams({ type: id === 'all' ? null : id })}
								className={cn(
									'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2.5 text-sm font-medium whitespace-nowrap transition-colors duration-150 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none touch:h-11 touch:min-w-11',
									typeFilter === id ? 'bg-[var(--segment)] text-foreground' : 'text-muted-foreground hover:bg-[var(--segment)]/60 hover:text-foreground'
								)}
							>
								{label}<span className="text-xs font-normal text-muted-foreground">{typeCounts[id]}</span>
							</button>
						))}
					</div>
					{cutNotice && <p role="status" className="text-xs text-muted-foreground">{cutNotice}</p>}
				</div>
			)}
			{inScope === 0 ? (
				(notesQuery.isPending || annotationsQuery.isPending || bookmarksQuery.isPending) ? (
					<p role="status" className="text-sm text-muted-foreground">{tr('Loading notes…', 'Carregando notas…')}</p>
				) : (notesQuery.isError || annotationsQuery.isError || bookmarksQuery.isError) ? null : (
					<EmptyState icon={NotebookPen} title={courseId !== null ? tr('No notes in this course yet', 'Ainda não há notas neste curso') : tr('No notes yet', 'Ainda não há notas')} actions={courseId !== null
						? <Link to="/notes" className={buttonVariants({ variant: 'default' })}>{tr('Show notes from all courses', 'Mostrar notas de todos os cursos')}</Link>
						: <ResumeOrBrowse />}>
						{tr('Open any lesson and use Notes to save an idea with a link back to the source.', 'Abra uma aula e use Notas para guardar uma ideia com um link de volta ao trecho.')}
					</EmptyState>
				)
			) : total === 0 ? (
				<EmptyState icon={Search} title={tr('No notes match your search', 'Nenhuma nota corresponde à busca')} actions={<>
					{queryText && <Button onClick={() => { setQueryText(''); sentQuery.current = ''; updateParams({ q: null }); }}>{tr('Clear search', 'Limpar busca')}</Button>}
					{typeFilter !== 'all' && <Button variant={query ? 'outline' : 'default'} onClick={() => updateParams({ type: null })}>{tr('Show all types', 'Mostrar todos os tipos')}</Button>}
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
											<div key={lesson.items[0].mediaId}>
												<h4 className="text-sm font-medium text-balance"><LessonName title={lesson.title} location={lesson.location} needle={needle} /></h4>
												<ul className="divide-y divide-[var(--study-rule)]">{lesson.items.map((entry) => renderItem(entry))}</ul>
											</div>
										))}
									</div>
								))}
							</section>
						);
					}) : (complete ? courseSections : courseSections.slice(0, 6)).map((section) => {
						const lessons = section.groups.map((group) => (
							<section key={group.items[0].mediaId} aria-label={group.lesson} className="pt-4">
								<h3 className="text-sm font-medium text-balance"><LessonName title={group.lesson} location={group.location} needle={needle} /></h3>
								<ul className="divide-y divide-[var(--study-rule)]">{group.items.map((entry) => renderItem(entry))}</ul>
							</section>
						));
						const open = queryText.trim() !== '' || !folded.has(section.id);
						return courseId === null ? (
							<section key={section.id} aria-label={section.title} className={cn(open && '[contain-intrinsic-size:auto_32rem] [content-visibility:auto]')}>
								<div className="flex items-center gap-2.5 border-b border-[var(--study-rule)] pb-1.5">
									<h2 className="flex min-w-0 items-center gap-2.5 text-base font-semibold"><CourseName id={section.id} title={section.title} /></h2>
									<span className="shrink-0 text-xs text-muted-foreground">{countItems(section.count)}</span>
									{queryText.trim() === '' && <Button type="button" variant="ghost" size="xs" className="ml-auto text-muted-foreground underline decoration-[var(--border-strong)] underline-offset-4 hover:text-foreground hover:decoration-current aria-expanded:bg-transparent" aria-expanded={open} onClick={() => setFolded((current) => { const next = new Set(current); if (!next.delete(section.id)) next.add(section.id); return next; })}>
										{open ? tr('Hide', 'Ocultar') : tr('Show', 'Mostrar')}<span className="sr-only"> {section.title}</span><ChevronDown aria-hidden="true" className={cn('transition-transform', open && 'rotate-180')} />
									</Button>}
								</div>
								{open && lessons}
							</section>
						) : <div key={section.id} className="space-y-2">{lessons}</div>;
					})}
				</div>
			)}
			{cardTarget && <MakeCardDialog entry={cardTarget} onClose={() => setCardTarget(null)} />}
		</div>
	);
}

/** Creates a review card from a note, highlight, or timestamp with the text as the back and Front focused. */
function MakeCardDialog({ entry, onClose }: { entry: Entry; onClose: () => void }) {
	const client = useQueryClient();
	const [text, setText] = useState({ front: '', back: entry.text });
	const back = text.back.trim() || extractClozeAnswers(text.front).map((item) => item.answer).join(' · ').trim();
	const create = useMutation({
		mutationFn: () => transport.createFlashcard(entry.mediaId, text.front.trim(), back, entry.kind === 'highlight' ? null : entry.positionSeconds),
		onSuccess: (created) => {
			client.setQueryData<Flashcard[]>(['flashcards', 'all'], (list) => (list ? [created, ...list] : list));
			void client.invalidateQueries({ queryKey: ['flashcards', 'all'] });
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			showToast({ text: tr('Card created', 'Cartão criado') });
			onClose();
		}
	});
	return (
		<Dialog open onOpenChange={(open) => { if (!open) onClose(); }} disablePointerDismissal={Boolean(text.front.trim())}>
			<DialogContent className="sm:max-w-lg">
				<DialogTitle className="pr-8 text-base font-semibold">{tr('Make a card', 'Criar cartão')}</DialogTitle>
				<form onSubmit={(event) => { event.preventDefault(); if (text.front.trim() && back && !create.isPending) create.mutate(); }} className="flex flex-col gap-3.5">
					<CardFields id="note-to-card" focusOnOpen value={text} onChange={setText} />
					{create.isError && <p role="alert" className="text-sm text-destructive">{tr('Could not save the card. Your text is still here; try again.', 'Não foi possível salvar o cartão. O texto continua aqui; tente de novo.')}</p>}
					<div className="flex justify-end gap-2">
						<Button type="button" variant="outline" onClick={onClose}>{tr('Cancel', 'Cancelar')}</Button>
						<Button type="submit" disabled={create.isPending || !text.front.trim() || !back}>{create.isPending ? tr('Saving…', 'Salvando…') : tr('Save card', 'Salvar cartão')}</Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
}
