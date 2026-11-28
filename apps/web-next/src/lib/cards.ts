import { tr } from '@/lib/i18n';
import { parseMarkdown, type Block, type Inline } from '@/lib/markdown';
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

export function ratingLabel(rating: ReviewRating): string {
	switch (rating) {
		case 'again': return tr('Again', 'De novo');
		case 'hard': return tr('Hard', 'Difícil');
		case 'good': return tr('Good', 'Bom');
		case 'easy': return tr('Easy', 'Fácil');
	}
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
const CLOZE_RE = /\{\{c([1-9]\d*)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;
const CLOZE_INDEX_RE = /\{\{c([1-9]\d*)::/g;
const ANKI_SOUND_RE = /\[sound:[^\]]+\]/gi;
const HTML_TAG_HINT_RE = /<\/?(?:br|b|strong|i|em|u|code|pre|ul|ol|li|p|div)\b[^>]*>/i;
const HTML_TAG_STRIP_RE = /<\/?[a-z][a-z0-9-]*(?:\s+[^>]*)?\s*\/?>/gi;
const HTML_ENTITY_RE = /&(lt|gt|quot|apos|nbsp|amp|#39|#\d+|#x[0-9a-f]+);/gi;

const escapeHtml = (text: string) =>
	text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\t/g, ' ');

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
		const items = block.items.map((item) => `<li>${inlineToHtml(item)}</li>`).join('');
		return `<${tag}>${items}</${tag}>`;
	}
	if (block.kind === 'code') {
		const langAttr = block.language ? ` class="language-${escapeHtml(block.language)}"` : '';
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

function decodeHtmlEntities(text: string): string {
	return text.replace(HTML_ENTITY_RE, (full, entity: string) => {
		const lower = entity.toLowerCase();
		switch (lower) {
			case 'lt': return '<';
			case 'gt': return '>';
			case 'quot': return '"';
			case 'apos':
			case '#39': return "'";
			case 'nbsp': return ' ';
			case 'amp': return '&';
			default: {
				if (lower.startsWith('#x')) {
					const code = Number.parseInt(lower.slice(2), 16);
					if (Number.isFinite(code) && code >= 32 && code <= 0x10ffff) return String.fromCodePoint(code);
				} else if (lower.startsWith('#')) {
					const code = Number.parseInt(lower.slice(1), 10);
					if (Number.isFinite(code) && code >= 32 && code <= 0x10ffff) return String.fromCodePoint(code);
				}
				return full;
			}
		}
	});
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
	let sentinel = '\uE000';
	while (raw.includes(sentinel)) sentinel += '\uE000';
	const placeholders: string[] = [];
	const stash = (replacement: string) => {
		const token = `${sentinel}${placeholders.length}${sentinel}`;
		placeholders.push(replacement);
		return token;
	};

	let text = raw
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
		.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

	text = text.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner: string) => {
		let lang = '';
		let body = inner;
		const codeMatch = /^\s*<code\b([^>]*)>([\s\S]*?)<\/code>\s*$/i.exec(inner);
		if (codeMatch) {
			const langMatch = /\blanguage-([a-z0-9_+-]+)/i.exec(codeMatch[1]);
			if (langMatch) lang = langMatch[1];
			body = codeMatch[2];
		}
		const decoded = decodeHtmlEntities(
			body.replace(/<br\s*\/?>/gi, '\n').replace(HTML_TAG_STRIP_RE, '')
		).replace(/^\n+|\n+$/g, '');
		return stash(`\n\`\`\`${lang}\n${decoded}\n\`\`\`\n`);
	});

	text = text.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner: string) => {
		const cleaned = decodeHtmlEntities(
			inner.replace(/<br\s*\/?>/gi, ' ').replace(HTML_TAG_STRIP_RE, '').replace(/\r?\n/g, ' ')
		).trim();
		return cleaned ? stash(`\`${cleaned}\``) : '';
	});

	text = text
		.replace(/<(div|p)\b[^>]*>\s*<br\s*\/?>\s*<\/\1>/gi, '\n')
		.replace(/<br\s*\/?>/gi, '\n');

	for (let pass = 0; pass < 3; pass += 1) {
		const next = text
			.replace(/<(b|strong)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _tag, inner: string) => wrapInlineLines(inner, '**'))
			.replace(/<(i|em)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _tag, inner: string) => wrapInlineLines(inner, '*'))
			.replace(/<u\b[^>]*>([\s\S]*?)<\/u>/gi, (_, inner: string) => wrapInlineLines(inner, '__'));
		if (next === text) break;
		text = next;
	}

	text = text
		.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => {
			const prefix = Number(level) >= 3 ? '###' : '##';
			const headingText = inner.replace(HTML_TAG_STRIP_RE, '').trim();
			return headingText ? `\n${prefix} ${headingText}\n` : '';
		})
		.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner: string) => {
			let index = 0;
			const items = inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (__, item: string) => {
				index += 1;
				return `\n${index}. ${item.replace(HTML_TAG_STRIP_RE, '').trim()}`;
			});
			return `\n${items.replace(HTML_TAG_STRIP_RE, '').trim()}\n`;
		})
		.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (_, inner: string) => {
			const items = inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (__, item: string) => `\n- ${item.replace(HTML_TAG_STRIP_RE, '').trim()}`);
			return `\n${items.replace(HTML_TAG_STRIP_RE, '').trim()}\n`;
		})
		.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, item: string) => `\n- ${item.trim()}\n`)
		.replace(/<\/div>[ \t]*<div\b[^>]*>/gi, '\n')
		.replace(/<\/p>[ \t]*<p\b[^>]*>/gi, '\n\n')
		.replace(/<\/?(?:div|blockquote|section|article|header|footer|tr|hr)\b[^>]*\/?>/gi, '\n')
		.replace(/<\/?p\b[^>]*>/gi, '\n\n')
		.replace(HTML_TAG_STRIP_RE, '');

	text = decodeHtmlEntities(text).replace(/\n{3,}/g, '\n\n');

	const placeholderRe = new RegExp(`${sentinel}(\\d+)${sentinel}`, 'g');
	text = text.replace(placeholderRe, (_, idx: string) => placeholders[Number(idx)] ?? '');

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

export function parseCardsDetailed(text: string): ParsedCardsResult {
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
	let skippedInvalid = 0;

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

		const frontCol = explicitFrontIdx ?? contentIndices[0] ?? 0;
		const backCol = explicitBackIdx ?? contentIndices.find((idx) => idx !== frontCol);

		const rawFront = fields[frontCol] ?? '';
		const rawBack = backCol !== undefined ? (fields[backCol] ?? '') : '';

		const front = decodeField(rawFront);
		if (!front) {
			skippedInvalid += 1;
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
		skippedInvalid
	};
}

/**
 * Reads tab-separated lines (the Anki export) or `front;back` / `front,back` when a line has no
 * tab. Comment lines (`#`) and lines without both sides are skipped.
 */
export function parseCards(text: string): CardText[] {
	return parseCardsDetailed(text).cards;
}
