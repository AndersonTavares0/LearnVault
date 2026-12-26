import { formatDuration } from '@/lib/player';
import { tr } from '@/lib/i18n';

export type ExportNote = { course: string; lesson: string; positionSeconds: number; positionLabel?: string; updatedAt: number; content: string };

/** PDF notes use the existing position field for a page. Older PDF notes have no page. */
export function formatNotePosition(position: number, pdf: boolean): string {
	if (!pdf) return formatDuration(position);
	return position > 0 ? tr(`Page ${position}`, `Página ${position}`) : tr('Open PDF', 'Abrir PDF');
}

/** Local calendar day of a note (`updatedAt` is in seconds), so "today" follows the reader's clock. */
export function dayKey(updatedAt: number): string {
	const date = new Date(updatedAt * 1000);
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
	const groups = new Map<string, T[]>();
	for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
	return groups;
}

/**
 * Markdown for the notes you are looking at: a heading per course, one per lesson, and a line per
 * note with its moment. Plain text only, so it opens anywhere and nothing is rewritten.
 */
export function notesToMarkdown(notes: ExportNote[]): string {
	const lines: string[] = ['# LearnVault notes', ''];
	const byCourse = groupBy(notes, (note) => note.course);
	for (const [course, courseNotes] of byCourse) {
		lines.push(`## ${course}`, '');
		for (const [lesson, lessonNotes] of groupBy(courseNotes, (note) => note.lesson)) {
			lines.push(`### ${lesson}`, '');
			// Each note keeps its own Markdown block, so a note that starts with a code fence, table or list stays one.
			for (const note of [...lessonNotes].sort((a, b) => a.positionSeconds - b.positionSeconds)) {
				lines.push(`**${note.positionLabel ?? formatDuration(note.positionSeconds)}**`, '', note.content.trim(), '');
			}
		}
	}
	return `${lines.join('\n').trimEnd()}\n`;
}
