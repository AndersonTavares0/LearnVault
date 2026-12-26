import { formatMinutes } from '@/lib/catalog';
import { tr } from '@/lib/i18n';
import { parseMarkdown, safeHref, type Block, type Inline } from '@/lib/markdown';
import type { ReviewRating } from '@/lib/transport';

/** Anki's plain-text exchange: one card per line, front and back separated by a tab. */

export type CardText = { front: string; back: string };
export type ParsedCard = CardText & { tags?: string[]; cloze?: boolean };
export type ParsedCardsResult = {
	cards: ParsedCard[];
	format: 'anki-tsv' | 'anki-cloze' | 'delimited';
	deckName: string | null;
	skippedInvalid: number;
};

export type TsvExportOptions = {
	deckName?: string;
	includeTags?: boolean;
};

export const REVIEW_RATINGS: readonly ReviewRating[] = ['again', 'hard', 'good', 'easy'] as const;

/** Default session size when more cards are due, so a backlog stays finishable without hiding the rest. */
export const REVIEW_BATCH_SIZE = 20;

export type UpcomingDay = { key: string; label: string; count: number; isToday: boolean };

/** Counts non-suspended cards due over the next 7 local calendar days (today includes anything overdue). */
export function upcomingDueByDay(cards: readonly { suspended?: boolean; nextDue: number }[], now: number, locale: string): UpcomingDay[] {
	const base = new Date(now * 1000);
	const startOfToday = new Date(base.getFullYear(), base.getMonth(), base.getDate());
	const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' });
	const days: UpcomingDay[] = Array.from({ length: 7 }, (_, offset) => {
		const date = new Date(startOfToday.getFullYear(), startOfToday.getMonth(), startOfToday.getDate() + offset);
		const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
		const label = offset === 0 ? tr('Today', 'Hoje') : weekday.format(date).replace(/\.$/, '');
		return { key, label, count: 0, isToday: offset === 0 };
	});
	const bounds = Array.from({ length: 8 }, (_, offset) =>
		Math.floor(new Date(startOfToday.getFullYear(), startOfToday.getMonth(), startOfToday.getDate() + offset).getTime() / 1000)
	);
	for (const card of cards) {
		if (card.suspended) continue;
		if (card.nextDue < bounds[1]) {
			days[0].count += 1;
			continue;
		}
		if (card.nextDue >= bounds[7]) continue;
		for (let i = 1; i < 7; i += 1) {
			if (card.nextDue < bounds[i + 1]) {
				days[i].count += 1;
				break;
			}
		}
	}
	return days;
}

export function ratingLabel(rating: ReviewRating): string {
	switch (rating) {
		case 'again': return tr('Again', 'Errei');
		case 'hard': return tr('Hard', 'Difícil');
		case 'good': return tr('Good', 'Bom');
		case 'easy': return tr('Easy', 'Fácil');
	}
}

/** Rough time to review some cards, three a minute: "about 9 min", "about 2 h 45 min" (to five minutes from an hour on). */
export function aboutReviewTime(cards: number): string {
	const minutes = Math.max(1, Math.round(cards / 3));
	const time = formatMinutes(minutes < 60 ? minutes : Math.round(minutes / 5) * 5);
	return tr(`about ${time}`, `cerca de ${time}`);
}

/** Matches backend `schedule_review` rules so rating buttons preview the exact next interval. */
export function previewIntervalLabel(intervalDays: number, rating: ReviewRating): string {
	if (rating === 'again') return tr('10m', '10 min');
	if (rating === 'hard') {
		if (intervalDays === 0) return tr('12h', '12 h');
		const next = Math.min(365, Math.max(intervalDays, Math.floor((intervalDays * 6) / 5)));
		return tr(`${next}d`, `${next} d`);
	}
	if (rating === 'good') {
		const next = intervalDays === 0 ? 1 : Math.min(365, intervalDays * 2);
		return tr(`${next}d`, `${next} d`);
	}
	const next = intervalDays === 0 ? 4 : Math.min(365, intervalDays * 3);
	return tr(`${next}d`, `${next} d`);
}

/** Most cards one import creates; a larger file is cut here and the reader is told. */
export const MAX_IMPORT_CARDS = 500;

const MAX_CARD_LENGTH = 4000;
const CLOZE_RE = /\{\{c([1-9]\d*)::((?:(?!::|\}\})[\s\S])*)(?:::((?:(?!::|\}\})[\s\S])*))?\}\}/g;
const CLOZE_INDEX_RE = /\{\{c([1-9]\d*)::/g;
const ANKI_SOUND_RE = /\[sound:[^\]]+\]/gi;
const HTML_TAG_HINT_RE = /<\/?(?:br|b|strong|i|em|u|code|pre|ul|ol|li|p|div)\b[^>]*>/i;

const escapeHtml = (text: string) =>
	text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\t/g, ' ');

const escapeHtmlAttribute = (text: string) =>
	escapeHtml(text).replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const quoted = (text: string) => `"${text.replace(/"/g, '""')}"`;

const sanitizeHeaderValue = (value?: string) => (value ?? '').replace(/[\r\n\t]+/g, ' ').trim();

const formatTags = (tags?: string[]) =>
	(tags ?? [])
		.map((tag) => tag.trim().replace(/\s+/g, '_'))
		.filter(Boolean)
		.join(' ');

function inlineToHtml(inlines: Inline[]): string {
	return inlines
		.map((item) => {
			const safe = escapeHtml(item.text);
			if (item.code) return `<code>${safe}</code>`;
			if (item.href && !item.href.startsWith('#')) return `<a href="${escapeHtmlAttribute(item.href)}">${safe}</a>`;
			if (item.bold) return `<b>${safe}</b>`;
			if (item.italic) return `<i>${safe}</i>`;
			if (item.underline) return `<u>${safe}</u>`;
			return safe;
		})
		.join('');
}

function blockToHtml(block: Block): string {
	if (block.kind === 'heading') {
		return `<h${block.level}>${inlineToHtml(block.inlines)}</h${block.level}>`;
	}
	if (block.kind === 'list') {
		const tag = block.ordered ? 'ol' : 'ul';
		const startAttr = block.ordered && block.start && block.start !== 1 ? ` start="${block.start}"` : '';
		const items = block.items.map((item) => `<li>${inlineToHtml(item)}</li>`).join('');
		return `<${tag}${startAttr}>${items}</${tag}>`;
	}
	if (block.kind === 'code') {
		const language = /^[a-z0-9_+-]+$/i.test(block.language ?? '') ? block.language : '';
		const langAttr = language ? ` class="language-${escapeHtmlAttribute(language)}"` : '';
		return `<pre><code${langAttr}>${escapeHtml(block.code).replace(/\n/g, '<br>')}</code></pre>`;
	}
	return block.lines.map((line) => inlineToHtml(line)).join('<br>');
}

function toHtml(text: string): string {
	const trimmed = text.trim();
	if (!trimmed) return '';
	const blocks = parseMarkdown(trimmed);
	if (blocks.length === 0) return escapeHtml(trimmed).replace(/\r?\n/g, '<br>');
	let out = '';
	for (let i = 0; i < blocks.length; i += 1) {
		const current = blocks[i];
		const prev = i > 0 ? blocks[i - 1] : null;
		if (prev && prev.kind === 'paragraph' && current.kind === 'paragraph') out += '<br><br>';
		out += blockToHtml(current);
	}
	return out;
}

function buildTsv(cards: (CardText & { tags?: string[] })[], options: TsvExportOptions | undefined, cloze: boolean): string {
	const deck = sanitizeHeaderValue(options?.deckName) || 'LearnVault';
	const headers = ['#separator:tab', '#html:true', `#deck:${deck}`];
	if (cloze) headers.push('#notetype:Cloze');
	if (options?.includeTags) headers.push('#tags column:3');
	const rows = cards.map((card) => {
		const base = `${quoted(toHtml(card.front))}\t${quoted(toHtml(card.back))}`;
		return options?.includeTags ? `${base}\t${quoted(formatTags(card.tags))}` : base;
	});
	return [...headers, ...rows].join('\n');
}

export function cardsToTsv(cards: (CardText & { tags?: string[] })[], options?: TsvExportOptions): string {
	// Anki's documented headers: fields are HTML, so line breaks survive as <br> and "<b>" stays literal text;
	// every field is quoted, so one that starts with a quote is not misread.
	return buildTsv(cards, options, false);
}

export function cardsToClozeTsv(cards: (CardText & { tags?: string[] })[], options?: TsvExportOptions): string {
	return buildTsv(cards, options, true);
}

export function cardsToMarkdown(cards: (CardText & { deckName?: string; lessonTitle?: string })[], title?: string): string {
	const heading = title?.trim() || tr('LearnVault flashcards', 'Cartões do LearnVault');
	const lines: string[] = [`# ${heading}`, ''];

	const byDeck = new Map<string, (CardText & { deckName?: string; lessonTitle?: string })[]>();
	for (const card of cards) {
		const deckKey = card.deckName?.trim() || '';
		const existing = byDeck.get(deckKey);
		if (existing) existing.push(card);
		else byDeck.set(deckKey, [card]);
	}

	for (const [deckKey, deckCards] of byDeck) {
		if (deckKey) lines.push(`## ${deckKey}`, '');
		const byLesson = new Map<string, CardText[]>();
		for (const card of deckCards) {
			const lessonKey = card.lessonTitle?.trim() || '';
			const existing = byLesson.get(lessonKey);
			if (existing) existing.push(card);
			else byLesson.set(lessonKey, [card]);
		}
		for (const [lessonKey, lessonCards] of byLesson) {
			if (lessonKey) lines.push(`### ${lessonKey}`, '');
			for (let i = 0; i < lessonCards.length; i += 1) {
				const card = lessonCards[i];
				lines.push(`**${tr('Front', 'Frente')}**`, '', card.front.trim(), '');
				lines.push(`**${tr('Back', 'Verso')}**`, '', card.back.trim(), '');
				if (i < lessonCards.length - 1) lines.push('---', '');
			}
		}
	}

	return `${lines.join('\n').trimEnd()}\n`;
}

export type CsvCard = CardText & {
	deckName?: string;
	lessonTitle?: string;
	state?: string;
	nextDue?: string;
	suspended?: boolean;
};

function csvCell(value: string): string {
	const safe = value.replace(/\r\n/g, '\n');
	return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** RFC 4180 CSV export for spreadsheets, including state and next review date. */
export function cardsToCsv(cards: CsvCard[]): string {
	const header = 'front,back,deck,lesson,state,next_due,suspended';
	const rows = cards.map((card) => [
		card.front.trim(),
		card.back.trim(),
		card.deckName ?? '',
		card.lessonTitle ?? '',
		card.state ?? '',
		card.nextDue ?? '',
		card.suspended ? 'true' : 'false'
	].map(csvCell).join(','));
	return `${[header, ...rows].join('\n')}\n`;
}

function wrapInlineLines(inner: string, marker: string): string {
	if (!inner.trim()) return inner;
	if (!inner.includes('\n')) {
		const leading = /^\s*/.exec(inner)?.[0] ?? '';
		const trailing = /\s*$/.exec(inner)?.[0] ?? '';
		const core = inner.trim();
		return `${leading}${marker}${core}${marker}${trailing}`;
	}
	return inner
		.split('\n')
		.map((line) => (line.trim() ? `${marker}${line.trim()}${marker}` : line))
		.join('\n');
}

function htmlToMarkdown(raw: string): string {
	const root = new DOMParser().parseFromString(raw, 'text/html').body;
	let sentinel = '\uE000';
	while (raw.includes(sentinel) || (root.textContent ?? '').includes(sentinel)) sentinel += '\uE000';
	const placeholders: string[] = [];
	const stash = (replacement: string) => {
		const token = `${sentinel}${placeholders.length}${sentinel}`;
		placeholders.push(replacement);
		return token;
	};
	const childrenText = (node: Node, depth: number): string => Array.from(node.childNodes).map((child) => render(child, depth + 1)).join('');
	const render = (node: Node, depth = 0): string => {
		if (node.nodeType === 3) return (node.nodeValue ?? '').replace(/\u00a0/g, ' ');
		if (!(node instanceof Element)) return '';
		const tag = node.tagName.toLowerCase();
		if (tag === 'script' || tag === 'style') return '';
		if (depth >= 100) return node.textContent ?? '';
		if (tag === 'br') return '\n';
		if (tag === 'pre') {
			const code = node.querySelector('code');
			const lang = code?.getAttribute('class')?.split(/\s+/).find((name) => /^language-[a-z0-9_+-]+$/i.test(name))?.slice('language-'.length) ?? '';
			const body = (code ? childrenText(code, depth + 1) : childrenText(node, depth + 1)).replace(/^\n+|\n+$/g, '');
			return stash(`\n\`\`\`${lang}\n${body}\n\`\`\`\n`);
		}
		if (tag === 'code') {
			const code = childrenText(node, depth).replace(/\r?\n/g, ' ').trim();
			return code ? stash(`\`${code}\``) : '';
		}
		const inner = childrenText(node, depth);
		if (tag === 'b' || tag === 'strong') return wrapInlineLines(inner, '**');
		if (tag === 'i' || tag === 'em') return wrapInlineLines(inner, '*');
		if (tag === 'u') return wrapInlineLines(inner, '__');
		if (/^h[1-6]$/.test(tag)) {
			const heading = inner.trim();
			return heading ? `\n${Number(tag[1]) >= 3 ? '###' : '##'} ${heading}\n` : '';
		}
		if (tag === 'a') {
			const href = safeHref(node.getAttribute('href') ?? '');
			const label = inner.trim();
			return href && !href.startsWith('#') && label ? `[${label}](${href})` : inner;
		}
		if (tag === 'ul' || tag === 'ol') {
			const items = Array.from(node.children).filter((child) => child.tagName.toLowerCase() === 'li');
			const start = tag === 'ol' ? Math.max(1, Number.parseInt(node.getAttribute('start') ?? '1', 10) || 1) : 1;
			return `\n${items.map((item, index) => `${tag === 'ol' ? start + index + '.' : '-'} ${childrenText(item, depth + 1).trim()}`).join('\n')}\n`;
		}
		if (tag === 'li') return `\n- ${inner.trim()}\n`;
		if (tag === 'p') return `\n\n${inner}\n\n`;
		if (['div', 'blockquote', 'section', 'article', 'header', 'footer', 'tr', 'hr'].includes(tag)) return `\n${inner}\n`;
		return inner;
	};
	let text = childrenText(root, 0).replace(/\n{3,}/g, '\n\n').trim();
	for (let idx = 0; idx < placeholders.length; idx += 1) {
		text = text.replaceAll(`${sentinel}${idx}${sentinel}`, placeholders[idx]);
	}
	return text.replace(/\n{3,}/g, '\n\n').trim();
}

export function extractClozeAnswers(text: string): { index: number; answer: string; hint?: string }[] {
	const out: { index: number; answer: string; hint?: string }[] = [];
	for (const match of text.matchAll(CLOZE_RE)) {
		const answer = match[2].trim();
		if (!answer) continue;
		const hint = match[3]?.trim();
		out.push(hint ? { index: Number(match[1]), answer, hint } : { index: Number(match[1]), answer });
	}
	return out;
}

export function hasCloze(text: string): boolean {
	return extractClozeAnswers(text).length > 0;
}

export function insertCloze(value: string, start: number, end: number): { value: string; start: number; end: number } {
	const s = Math.max(0, Math.min(start, value.length));
	const e = Math.max(s, Math.min(end, value.length));
	let maxIndex = 0;
	for (const match of value.matchAll(CLOZE_INDEX_RE)) {
		maxIndex = Math.max(maxIndex, Number(match[1]));
	}
	const nextIndex = maxIndex + 1;
	const selected = value.slice(s, e);
	const inner = selected || 'text';
	const prefix = `{{c${nextIndex}::`;
	const suffix = '}}';
	return {
		value: `${value.slice(0, s)}${prefix}${inner}${suffix}${value.slice(e)}`,
		start: s + prefix.length,
		end: s + prefix.length + inner.length
	};
}

/** Counts imported notes containing multiple distinct Anki Cloze indices (`c1`, `c2`, ...). */
export function countMultiClozeNotes(cards: CardText[]): number {
	let count = 0;
	for (const card of cards) {
		const indices = new Set(extractClozeAnswers(card.front).map((c) => c.index));
		if (indices.size > 1) count += 1;
	}
	return count;
}

/**
 * Splits multi-cloze Anki notes (`{{c1::A}} ... {{c2::B}}`) into one card per cloze index,
 * matching Anki's Cloze note type behavior while unwrapping inactive deletions into context text.
 */
export function expandMultiClozeCards(cards: ParsedCard[]): ParsedCard[] {
	const out: ParsedCard[] = [];
	for (const card of cards) {
		const answers = extractClozeAnswers(card.front);
		const distinctIndices = [...new Set(answers.map((item) => item.index))].sort((a, b) => a - b);
		if (distinctIndices.length <= 1) {
			out.push(card);
			continue;
		}
		const fullAutoBack = answers.map((item) => item.answer).join(' · ').trim();
		const hasCustomBack = Boolean(card.back.trim() && card.back.trim() !== fullAutoBack);
		for (const activeIndex of distinctIndices) {
			const focusedFront = card.front.replace(CLOZE_RE, (full, rawIdx: string, rawAnswer: string) => {
				if (Number(rawIdx) === activeIndex) return full;
				return rawAnswer.trim();
			});
			const activeAnswers = answers
				.filter((item) => item.index === activeIndex)
				.map((item) => item.answer)
				.join(' · ')
				.trim();
			const focusedBack = hasCustomBack ? card.back : activeAnswers;
			out.push({
				...card,
				front: focusedFront.slice(0, MAX_CARD_LENGTH).trim(),
				back: focusedBack.slice(0, MAX_CARD_LENGTH).trim(),
				cloze: true
			});
		}
	}
	return out;
}

/** Detects compressed `.apkg`/`.colpkg` packages so the UI can guide the learner instead of garbling binary data. */
export function isApkgFile(fileName: string, headBytes?: Uint8Array): boolean {
	if (/\.(?:apkg|colpkg)$/i.test(fileName.trim())) return true;
	if (headBytes && headBytes.length >= 4) {
		return headBytes[0] === 0x50 && headBytes[1] === 0x4b && headBytes[2] === 0x03 && headBytes[3] === 0x04;
	}
	return false;
}

const normalizeKeyPart = (text: string) => text.trim().replace(/\s+/g, ' ');

export function dedupeCards<T extends CardText>(incoming: T[], existing: CardText[]): { unique: T[]; duplicateCount: number } {
	const seen = new Set(existing.map((card) => `${normalizeKeyPart(card.front)}\0${normalizeKeyPart(card.back)}`));
	const unique: T[] = [];
	let duplicateCount = 0;
	for (const card of incoming) {
		const key = `${normalizeKeyPart(card.front)}\0${normalizeKeyPart(card.back)}`;
		if (seen.has(key)) {
			duplicateCount += 1;
		} else {
			seen.add(key);
			unique.push(card);
		}
	}
	return { unique, duplicateCount };
}

export function cardStage(card: { intervalDays: number; nextDue: number }, now: number): 'new' | 'due' | 'learning' | 'mastered' {
	if (card.intervalDays >= 21) return 'mastered';
	if (card.intervalDays === 0 && card.nextDue <= now) return 'new';
	if (card.nextDue <= now) return 'due';
	return 'learning';
}

type HeaderState = {
	separator: string | null;
	html: boolean | null;
	deckName: string | null;
	isClozeNoteType: boolean;
	tagsColumn: number | null;
	columns: string[] | null;
	sawAnkiHeader: boolean;
};

function parseSeparatorSpec(raw: string): string | null {
	if (raw === '\t' || raw === ' ') return raw;
	const normalized = raw.trim().toLowerCase();
	switch (normalized) {
		case 'tab':
		case '\\t': return '\t';
		case 'comma':
		case ',': return ',';
		case 'semicolon':
		case ';': return ';';
		case 'pipe':
		case '|': return '|';
		case 'space': return ' ';
		default: return null;
	}
}

function parseHeaderLine(line: string, headers: HeaderState): void {
	const body = line.trimStart().slice(1);
	const colon = body.indexOf(':');
	if (colon < 0) return;
	const key = body.slice(0, colon).trim().toLowerCase();
	const rawVal = body.slice(colon + 1);
	const val = rawVal.trim();

	if (key === 'separator') {
		const sep = parseSeparatorSpec(rawVal);
		if (sep !== null) {
			headers.separator = sep;
			headers.sawAnkiHeader = true;
		}
	} else if (key === 'html') {
		const lower = val.toLowerCase();
		if (lower === 'true' || lower === 'false') {
			headers.html = lower === 'true';
			headers.sawAnkiHeader = true;
		}
	} else if (key === 'deck') {
		headers.deckName = val || null;
		headers.sawAnkiHeader = true;
	} else if (key === 'notetype') {
		if (/cloze/i.test(val)) headers.isClozeNoteType = true;
		headers.sawAnkiHeader = true;
	} else if (key === 'tags column') {
		const parsed = Number.parseInt(val, 10);
		if (Number.isFinite(parsed) && parsed >= 1) {
			headers.tagsColumn = parsed - 1;
			headers.sawAnkiHeader = true;
		}
	} else if (key === 'columns') {
		const splitSep = headers.separator ?? (val.includes('\t') ? '\t' : val.includes(';') ? ';' : val.includes('|') ? '|' : ',');
		headers.columns = val.split(splitSep).map((col) => col.trim().toLowerCase()).filter(Boolean);
		headers.sawAnkiHeader = true;
	}
}

function hasUnquotedChar(text: string, target: string): boolean {
	let inQuotes = false;
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i];
		if (ch === '"') {
			if (inQuotes && text[i + 1] === '"') i += 1;
			else inQuotes = !inQuotes;
		} else if (!inQuotes && ch === target) {
			return true;
		}
	}
	return false;
}

function parseDelimitedRecord(raw: string, separator: string): string[] {
	const fields: string[] = [];
	let field = '';
	let inQuotes = false;
	let atFieldStart = true;
	let leadingSpaces = '';

	for (let i = 0; i < raw.length; i += 1) {
		const ch = raw[i];
		if (inQuotes) {
			if (ch === '"') {
				if (raw[i + 1] === '"') {
					field += '"';
					i += 1;
				} else {
					inQuotes = false;
				}
			} else {
				field += ch;
			}
			continue;
		}

		if (atFieldStart) {
			if (ch === ' ' && separator !== ' ') {
				leadingSpaces += ch;
				continue;
			}
			if (ch === '"') {
				leadingSpaces = '';
				inQuotes = true;
				atFieldStart = false;
				continue;
			}
			if (leadingSpaces) {
				field += leadingSpaces;
				leadingSpaces = '';
			}
			atFieldStart = false;
		}

		if (ch === separator) {
			fields.push(field);
			field = '';
			atFieldStart = true;
			leadingSpaces = '';
		} else {
			field += ch;
		}
	}
	fields.push(leadingSpaces ? field + leadingSpaces : field);
	return fields;
}

function scanRecords(normalized: string, headers: HeaderState): { records: { fields: string[]; raw: string }[]; primarySep: string } {
	// First extract leading/unquoted comment lines and collect raw data segments,
	// or detect primary separator after reading headers at the top.
	const lines = normalized.split('\n');
	let dataStartLine = 0;
	while (dataStartLine < lines.length) {
		const trimmed = lines[dataStartLine].trimStart();
		if (!trimmed) {
			dataStartLine += 1;
			continue;
		}
		if (trimmed.startsWith('#')) {
			parseHeaderLine(trimmed, headers);
			dataStartLine += 1;
			continue;
		}
		break;
	}

	const body = lines.slice(dataStartLine).join('\n');
	const primarySep =
		headers.separator ??
		(hasUnquotedChar(body, '\t')
			? '\t'
			: hasUnquotedChar(body, ';')
				? ';'
				: hasUnquotedChar(body, ',')
					? ','
					: '\t');

	const records: { fields: string[]; raw: string }[] = [];
	let i = 0;
	while (i < body.length) {
		// At record boundary (outside quotes), skip blank lines and comment/header lines.
		const lineEnd = body.indexOf('\n', i);
		const sliceEnd = lineEnd === -1 ? body.length : lineEnd;
		const line = body.slice(i, sliceEnd);
		const trimmedLine = line.trimStart();
		if (!trimmedLine) {
			i = sliceEnd + 1;
			continue;
		}
		if (trimmedLine.startsWith('#')) {
			parseHeaderLine(trimmedLine, headers);
			i = sliceEnd + 1;
			continue;
		}

		// Parse one RFC-4180 record starting at `i` (may span multiple lines inside quotes).
		const recordStart = i;
		let inQuotes = false;
		let atFieldStart = true;
		let recordEnd = body.length;

		while (i < body.length) {
			const ch = body[i];
			if (inQuotes) {
				if (ch === '"') {
					if (body[i + 1] === '"') {
						i += 2;
						continue;
					}
					inQuotes = false;
				}
				i += 1;
				continue;
			}
			if (atFieldStart) {
				if (ch === ' ' && primarySep !== ' ') {
					i += 1;
					continue;
				}
				if (ch === '"') {
					inQuotes = true;
					atFieldStart = false;
					i += 1;
					continue;
				}
				atFieldStart = false;
			}
			if (ch === primarySep) {
				atFieldStart = true;
				i += 1;
				continue;
			}
			if (ch === '\n') {
				recordEnd = i;
				i += 1;
				break;
			}
			i += 1;
		}

		const rawRecord = body.slice(recordStart, recordEnd);
		records.push({ fields: parseDelimitedRecord(rawRecord, primarySep), raw: rawRecord });
	}

	return { records, primarySep };
}

function resolveColumns(headers: HeaderState): { frontIdx: number | null; backIdx: number | null; tagsIdx: number | null } {
	let tagsIdx = headers.tagsColumn;
	let frontIdx: number | null = null;
	let backIdx: number | null = null;

	if (headers.columns) {
		headers.columns.forEach((name, idx) => {
			if ((name === 'tags' || name === 'tag') && tagsIdx === null) tagsIdx = idx;
			else if (frontIdx === null && (name === 'front' || name === 'question' || name === 'text' || name === 'expression')) frontIdx = idx;
			else if (backIdx === null && (name === 'back' || name === 'answer' || name === 'extra' || name === 'back extra' || name === 'meaning')) backIdx = idx;
		});
	}
	return { frontIdx, backIdx, tagsIdx };
}

/** Which file column becomes the front and back (0-based); `back: null` leaves the back empty. */
export type ColumnChoice = { front: number; back: number | null };
export type ImportRowIssue = { front: string; back: string; reason: 'front' | 'back' };
export type CardColumns = {
	/** Most fields any row has: how many "Column N becomes…" choices the import offers. */
	columnCount: number;
	/** The columns used (the detected ones unless the caller chose others). */
	columns: ColumnChoice;
	/** Rows left out: an empty front or an empty back. */
	invalid: ImportRowIssue[];
	/** Column holding Anki tags, when the file names one; it is never a front or back by default. */
	tagsColumn: number | null;
};

export function parseCardsDetailed(text: string): ParsedCardsResult {
	const { cards, format, deckName, skippedInvalid } = parseCardsWithColumns(text);
	return { cards, format, deckName, skippedInvalid };
}

/** Parses like `parseCardsDetailed`, optionally with the front/back columns chosen by the reader, and reports the columns. */
export function parseCardsWithColumns(text: string, choice?: Partial<ColumnChoice>): ParsedCardsResult & CardColumns {
	const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
	const headers: HeaderState = {
		separator: null,
		html: null,
		deckName: null,
		isClozeNoteType: false,
		tagsColumn: null,
		columns: null,
		sawAnkiHeader: false
	};

	const { records, primarySep } = scanRecords(normalized, headers);
	const { frontIdx: explicitFrontIdx, backIdx: explicitBackIdx, tagsIdx } = resolveColumns(headers);

	const decodeField = (raw: string) => {
		const trimmed = raw.replace(ANKI_SOUND_RE, '').trim();
		const useHtml = headers.html === true || (headers.html !== false && HTML_TAG_HINT_RE.test(trimmed));
		const converted = useHtml ? htmlToMarkdown(trimmed) : trimmed;
		return converted.replace(ANKI_SOUND_RE, '').trim().slice(0, MAX_CARD_LENGTH).trim();
	};

	const cards: ParsedCard[] = [];
	const invalid: ImportRowIssue[] = [];
	let skippedInvalid = 0;
	let columnCount = 0;
	let usedColumns: ColumnChoice | null = null;

	for (const record of records) {
		let fields = record.fields;
		if (fields.length === 1 && primarySep === '\t' && !headers.isClozeNoteType && !hasCloze(fields[0])) {
			const delimiterCheck = record.raw.replace(/&(?:[a-z]+|#\d+|#x[0-9a-f]+);/gi, '');
			if (hasUnquotedChar(delimiterCheck, ';')) fields = parseDelimitedRecord(record.raw, ';');
			else if (hasUnquotedChar(record.raw, ',')) fields = parseDelimitedRecord(record.raw, ',');
			else if (!fields[0].includes('{{') && fields[0].includes('::')) {
				const sepAt = fields[0].indexOf('::');
				fields = [fields[0].slice(0, sepAt), fields[0].slice(sepAt + 2)];
			}
		}

		const contentIndices: number[] = [];
		for (let idx = 0; idx < fields.length; idx += 1) {
			if (idx !== tagsIdx) contentIndices.push(idx);
		}

		columnCount = Math.max(columnCount, fields.length);
		const frontCol = choice?.front ?? explicitFrontIdx ?? contentIndices[0] ?? 0;
		const backCol = choice && 'back' in choice ? (choice.back ?? undefined) : (explicitBackIdx ?? contentIndices.find((idx) => idx !== frontCol));
		usedColumns ??= { front: frontCol, back: backCol ?? null };

		const rawFront = fields[frontCol] ?? '';
		const rawBack = backCol !== undefined ? (fields[backCol] ?? '') : '';

		const front = decodeField(rawFront);
		if (!front) {
			skippedInvalid += 1;
			invalid.push({ front: '', back: decodeField(rawBack), reason: 'front' });
			continue;
		}

		let back = decodeField(rawBack);
		const clozeMatches = extractClozeAnswers(front);
		const isCloze = clozeMatches.length > 0;

		if (isCloze && !back) {
			back = clozeMatches.map((item) => item.answer).join(' · ').slice(0, MAX_CARD_LENGTH).trim();
		}

		if (!back) {
			skippedInvalid += 1;
			invalid.push({ front, back: '', reason: 'back' });
			continue;
		}

		const card: ParsedCard = { front, back };
		if (isCloze) card.cloze = true;

		if (tagsIdx !== null && tagsIdx < fields.length) {
			const parsedTags = fields[tagsIdx]
				.trim()
				.split(/\s+/)
				.map((tag) => tag.trim())
				.filter(Boolean);
			if (parsedTags.length > 0) card.tags = parsedTags;
		}

		cards.push(card);
	}

	const format: ParsedCardsResult['format'] =
		headers.isClozeNoteType || cards.some((card) => card.cloze)
			? 'anki-cloze'
			: headers.sawAnkiHeader || primarySep === '\t'
				? 'anki-tsv'
				: 'delimited';

	return {
		cards,
		format,
		deckName: headers.deckName,
		skippedInvalid,
		columnCount,
		columns: usedColumns ?? { front: choice?.front ?? explicitFrontIdx ?? 0, back: choice?.back ?? explicitBackIdx ?? null },
		invalid,
		tagsColumn: tagsIdx
	};
}

/**
 * Reads tab-separated lines (the Anki export) or `front;back` / `front,back` when a line has no
 * tab. Comment lines (`#`) and lines without both sides are skipped.
 */
export function parseCards(text: string): CardText[] {
	return parseCardsDetailed(text).cards;
}
