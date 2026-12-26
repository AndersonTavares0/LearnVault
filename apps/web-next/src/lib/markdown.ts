/**
 * Markdown parser that turns text into plain data drawn by React (components/markdown.tsx),
 * so user or course text never becomes raw HTML. `parseMarkdown` keeps the compact block set
 * used by flashcards; `parseDocumentMarkdown` adds h1/h4, quotes, rules, nested/task lists,
 * tables, safe links and image alt placeholders for notes and text lessons.
 */
export type Inline = { text: string; bold?: boolean; italic?: boolean; underline?: boolean; code?: boolean; href?: string; image?: boolean };
export type Block =
	| { kind: 'paragraph'; lines: Inline[][] }
	| { kind: 'heading'; level: 2 | 3; inlines: Inline[] }
	| { kind: 'list'; ordered: boolean; start?: number; items: Inline[][] }
	| { kind: 'code'; language?: string; code: string };

export type DocumentListItem = { inlines: Inline[]; checked?: boolean; children?: DocumentListBlock[] };
export type DocumentListBlock = { kind: 'list'; ordered: boolean; start?: number; items: DocumentListItem[] };
export type DocumentBlock =
	| { kind: 'paragraph'; lines: Inline[][] }
	| { kind: 'heading'; level: 1 | 2 | 3 | 4; inlines: Inline[] }
	| DocumentListBlock
	| { kind: 'code'; language?: string; code: string }
	| { kind: 'quote'; lines: Inline[][] }
	| { kind: 'rule' }
	| { kind: 'table'; headers: Inline[][]; rows: Inline[][][] };

/** Allows only http(s), mailto, and simple same-page #anchors; rejects javascript:, data:, file:, etc. */
export function safeHref(raw: string): string | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (/^#[A-Za-z0-9._:-]+$/.test(trimmed)) return trimmed;
	if (/^mailto:[^\s<>"]+$/i.test(trimmed)) return trimmed;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
	} catch {
		return null;
	}
	return null;
}

// Linear-time inline scanner so untrusted or malformed text can never backtrack catastrophically.
const WORD_CHAR = /[\p{L}\p{N}_]/u;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Parses `(url)` or `(url "title")` with at most one level of balanced parentheses, in linear time. */
function parseLinkTarget(text: string, openParen: number): { url: string; end: number } | null {
	let pos = openParen + 1;
	const urlStart = pos;
	while (pos < text.length) {
		const ch = text[pos];
		if (ch === '(') {
			pos += 1;
			while (pos < text.length && text[pos] !== '(' && text[pos] !== ')' && !/\s/.test(text[pos])) pos += 1;
			if (text[pos] !== ')') return null;
			pos += 1;
		} else if (ch === ')' || /\s/.test(ch)) {
			break;
		} else {
			pos += 1;
		}
	}
	const urlEnd = pos;
	if (urlEnd === urlStart) return null;
	if (text[pos] === ' ' || text[pos] === '\t') {
		while (text[pos] === ' ' || text[pos] === '\t') pos += 1;
		if (text[pos] !== '"') return null;
		pos += 1;
		while (pos < text.length && text[pos] !== '"' && text[pos] !== '\n') pos += 1;
		if (text[pos] !== '"') return null;
		pos += 1;
		while (text[pos] === ' ' || text[pos] === '\t') pos += 1;
	}
	if (text[pos] !== ')') return null;
	return { url: text.slice(urlStart, urlEnd), end: pos + 1 };
}

export function parseInline(text: string): Inline[] {
	const out: Inline[] = [];
	let plain = '';
	const flushPlain = () => {
		if (plain) {
			out.push({ text: plain });
			plain = '';
		}
	};

	let noTick = false;
	let noDoubleStar = false;
	let noDoubleUnder = false;
	let noStar = false;
	let noBracket = false;
	const lastCloseParen = text.lastIndexOf(')');
	let bracketFailUntil = -1;

	let i = 0;
	while (i < text.length) {
		const ch = text[i];

		if (ch === '`' && !noTick) {
			const close = text.indexOf('`', i + 1);
			if (close === -1) noTick = true;
			else if (close > i + 1 && !text.slice(i + 1, close).includes('\n')) {
				flushPlain();
				out.push({ text: text.slice(i + 1, close), code: true });
				i = close + 1;
				continue;
			}
		}

		const isImage = ch === '!' && text[i + 1] === '[';
		if ((isImage || ch === '[') && !noBracket && i >= bracketFailUntil) {
			const labelStart = isImage ? i + 2 : i + 1;
			const closeBracket = text.indexOf(']', labelStart);
			if (closeBracket === -1) {
				noBracket = true;
			} else if ((isImage || closeBracket > labelStart) && !text.slice(labelStart, closeBracket).includes('\n') && text[closeBracket + 1] === '(') {
				if (lastCloseParen < closeBracket + 2) {
					noBracket = true;
				} else {
					const target = parseLinkTarget(text, closeBracket + 1);
					if (target) {
						flushPlain();
						if (isImage) {
							out.push({ text: text.slice(labelStart, closeBracket).trim(), image: true });
						} else {
							const href = safeHref(target.url);
							const label = text.slice(labelStart, closeBracket);
							if (href) out.push({ text: label, href });
							else if (URL_SCHEME.test(target.url.trim())) out.push({ text: text.slice(i, target.end) });
							else out.push({ text: label });
						}
						i = target.end;
						continue;
					}
					bracketFailUntil = closeBracket;
				}
			} else {
				bracketFailUntil = closeBracket;
			}
		}

		if (ch === '*' && text[i + 1] === '*' && !noDoubleStar) {
			const close = text.indexOf('**', i + 2);
			if (close === -1) noDoubleStar = true;
			else if (close > i + 2 && !text.slice(i + 2, close).includes('\n') && !text.slice(i + 2, close).includes('*')) {
				flushPlain();
				out.push({ text: text.slice(i + 2, close), bold: true });
				i = close + 2;
				continue;
			}
		}

		// Underline needs a boundary on both sides, so a name like __init__ or snake__case stays as typed.
		if (ch === '_' && text[i + 1] === '_' && !noDoubleUnder && (i === 0 || !WORD_CHAR.test(text[i - 1]))) {
			const close = text.indexOf('__', i + 2);
			if (close === -1) noDoubleUnder = true;
			else {
				const inner = text.slice(i + 2, close);
				const after = close + 2 < text.length ? text[close + 2] : '';
				if (inner.length > 0 && !inner.includes('\n') && !inner.includes('_') && !(after && WORD_CHAR.test(after))) {
					flushPlain();
					out.push({ text: inner, underline: true });
					i = close + 2;
					continue;
				}
			}
		}

		if (ch === '*' && !noStar && i + 1 < text.length && text[i + 1] !== '*' && !/\s/.test(text[i + 1])) {
			const close = text.indexOf('*', i + 1);
			if (close === -1) noStar = true;
			else if (close > i + 1 && !text.slice(i + 1, close).includes('\n')) {
				flushPlain();
				out.push({ text: text.slice(i + 1, close), italic: true });
				i = close + 1;
				continue;
			}
		}

		plain += ch;
		i += 1;
	}
	flushPlain();
	return out;
}

export function parseMarkdown(source: string): Block[] {
	const blocks: Block[] = [];
	let fence: { language?: string; lines: string[] } | null = null;
	for (const line of source.replace(/\r\n?/g, '\n').split('\n')) {
		const fenceMatch = /^```([a-z0-9_+-]*)\s*$/i.exec(line);
		if (fence) {
			if (fenceMatch) {
				blocks.push({ kind: 'code', ...(fence.language ? { language: fence.language } : {}), code: fence.lines.join('\n') });
				fence = null;
			} else {
				fence.lines.push(line);
			}
			continue;
		}
		if (fenceMatch) {
			fence = { ...(fenceMatch[1] ? { language: fenceMatch[1] } : {}), lines: [] };
			continue;
		}
		const heading = /^(#{2,3}) (.+)$/.exec(line);
		const bullet = /^[-*] (.+)$/.exec(line);
		const numbered = /^(\d+)\. (.+)$/.exec(line);
		const last = blocks.at(-1);
		if (heading) blocks.push({ kind: 'heading', level: heading[1].length as 2 | 3, inlines: parseInline(heading[2]) });
		else if (bullet || numbered) {
			const ordered = Boolean(numbered);
			const start = numbered ? Number(numbered[1]) : undefined;
			const item = parseInline(bullet ? bullet[1] : numbered![2]);
			if (last?.kind === 'list' && last.ordered === ordered) last.items.push(item);
			else blocks.push({ kind: 'list', ordered, ...(start && start !== 1 ? { start } : {}), items: [item] });
		} else if (line.trim() === '') {
			blocks.push({ kind: 'paragraph', lines: [] });
		} else if (last?.kind === 'paragraph' && last.lines.length > 0) last.lines.push(parseInline(line));
		else if (last?.kind === 'paragraph') last.lines.push(parseInline(line));
		else blocks.push({ kind: 'paragraph', lines: [parseInline(line)] });
	}
	if (fence) blocks.push({ kind: 'code', ...(fence.language ? { language: fence.language } : {}), code: fence.lines.join('\n') });
	return blocks.filter((block) => block.kind !== 'paragraph' || block.lines.length > 0);
}

const RULE_LINE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const LIST_LINE = /^([ \t]*)(?:([-*+])|(\d+)\.) (.+)$/;
const TASK_PREFIX = /^\[([ xX])\] (.*)$/;
const TABLE_CELL_SEP = /^:?-{3,}:?$/;

function isTableSeparator(line: string): boolean {
	if (!line.includes('|') || !line.includes('---')) return false;
	const cells = splitTableRow(line);
	return cells.length >= 2 && cells.every((cell) => TABLE_CELL_SEP.test(cell));
}

function splitTableRow(line: string): string[] {
	const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
	return trimmed.split('|').map((cell) => cell.trim());
}

/** Full Markdown document parser for notes and text lessons. Linear-time, never produces raw HTML. */
export function parseDocumentMarkdown(source: string): DocumentBlock[] {
	const lines = source.replace(/\r\n?/g, '\n').split('\n');
	const blocks: DocumentBlock[] = [];
	let fence: { language?: string; lines: string[] } | null = null;
	// Stack of active nested lists by indent width.
	let listStack: { indent: number; list: DocumentListBlock }[] = [];
	const closeLists = () => { listStack = []; };

	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i];
		const fenceMatch = /^```([a-z0-9_+-]*)\s*$/i.exec(line);
		if (fence) {
			if (fenceMatch) {
				blocks.push({ kind: 'code', ...(fence.language ? { language: fence.language } : {}), code: fence.lines.join('\n') });
				fence = null;
			} else {
				fence.lines.push(line);
			}
			continue;
		}
		if (fenceMatch) {
			closeLists();
			fence = { ...(fenceMatch[1] ? { language: fenceMatch[1] } : {}), lines: [] };
			continue;
		}
		if (line.trim() === '') {
			closeLists();
			blocks.push({ kind: 'paragraph', lines: [] });
			continue;
		}
		if (RULE_LINE.test(line)) {
			closeLists();
			blocks.push({ kind: 'rule' });
			continue;
		}
		const heading = /^(#{1,4}) (.+)$/.exec(line);
		if (heading) {
			closeLists();
			blocks.push({ kind: 'heading', level: heading[1].length as 1 | 2 | 3 | 4, inlines: parseInline(heading[2]) });
			continue;
		}
		const quote = /^>\s?(.*)$/.exec(line);
		if (quote) {
			closeLists();
			const last = blocks.at(-1);
			const parsed = parseInline(quote[1]);
			if (last?.kind === 'quote') last.lines.push(parsed);
			else blocks.push({ kind: 'quote', lines: [parsed] });
			continue;
		}
		// Table: a pipe header line followed by a separator line.
		if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
			closeLists();
			const headers = splitTableRow(line).map(parseInline);
			const rows: Inline[][][] = [];
			i += 2;
			while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
				rows.push(splitTableRow(lines[i]).map(parseInline));
				i += 1;
			}
			i -= 1;
			blocks.push({ kind: 'table', headers, rows });
			continue;
		}
		const listMatch = LIST_LINE.exec(line);
		if (listMatch) {
			const indent = listMatch[1].replace(/\t/g, '  ').length;
			const ordered = Boolean(listMatch[3]);
			const start = ordered ? Number(listMatch[3]) : undefined;
			let body = listMatch[4];
			let checked: boolean | undefined;
			if (!ordered) {
				const task = TASK_PREFIX.exec(body);
				if (task) {
					checked = task[1].toLowerCase() === 'x';
					body = task[2];
				}
			}
			const item: DocumentListItem = checked === undefined ? { inlines: parseInline(body) } : { inlines: parseInline(body), checked };

			while (listStack.length > 0 && indent < listStack.at(-1)!.indent) listStack.pop();
			const top = listStack.at(-1);
			const newList = (): DocumentListBlock => ({ kind: 'list', ordered, ...(start && start !== 1 ? { start } : {}), items: [item] });
			const appendChild = (parentItem: DocumentListItem) => {
				const existing = parentItem.children?.at(-1);
				if (existing && existing.ordered === ordered) {
					existing.items.push(item);
					listStack.push({ indent, list: existing });
				} else {
					const childList = newList();
					parentItem.children = [...(parentItem.children ?? []), childList];
					listStack.push({ indent, list: childList });
				}
			};
			if (top && indent > top.indent) {
				const parentItem = top.list.items.at(-1);
				if (parentItem) appendChild(parentItem);
				else top.list.items.push(item);
			} else if (top && top.list.ordered === ordered) {
				top.list.items.push(item);
			} else if (top && listStack.length > 1) {
				listStack.pop();
				const parentItem = listStack.at(-1)!.list.items.at(-1);
				if (parentItem) appendChild(parentItem);
				else {
					const root = newList();
					blocks.push(root);
					listStack = [{ indent, list: root }];
				}
			} else {
				const root = newList();
				blocks.push(root);
				listStack = [{ indent, list: root }];
			}
			continue;
		}

		closeLists();
		const last = blocks.at(-1);
		if (last?.kind === 'paragraph') last.lines.push(parseInline(line));
		else blocks.push({ kind: 'paragraph', lines: [parseInline(line)] });
	}
	if (fence) blocks.push({ kind: 'code', ...(fence.language ? { language: fence.language } : {}), code: fence.lines.join('\n') });
	return blocks.filter((block) => block.kind !== 'paragraph' || block.lines.length > 0);
}

function inlinePlain(inlines: Inline[]): string {
	return inlines.map((part) => part.text).join('');
}

function listPlain(list: DocumentListBlock): string {
	return list.items.map((item) => [inlinePlain(item.inlines), ...(item.children?.map(listPlain) ?? [])].filter(Boolean).join(' · ')).join(' · ');
}

/** Strips inline and block Markdown delimiters into a single clean text line for compact previews. */
export function plainTextMarkdown(source: string): string {
	return parseDocumentMarkdown(source)
		.map((block) => {
			if (block.kind === 'heading') return inlinePlain(block.inlines);
			if (block.kind === 'list') return listPlain(block);
			if (block.kind === 'code') return block.code.replace(/\s+/g, ' ').trim();
			if (block.kind === 'quote') return block.lines.map(inlinePlain).join(' ');
			if (block.kind === 'rule') return '';
			if (block.kind === 'table') return [block.headers.map(inlinePlain).join(' '), ...block.rows.map((row) => row.map(inlinePlain).join(' '))].join(' ');
			return block.lines.map(inlinePlain).join(' ');
		})
		.filter(Boolean)
		.join(' ')
		.trim();
}

export type Format = 'bold' | 'italic' | 'underline' | 'code' | 'h2' | 'h3' | 'bullets' | 'numbered';

/** Applies a format to the selected text, returning the new text and where the selection ends up. */
export function applyFormat(value: string, start: number, end: number, format: Format): { value: string; start: number; end: number } {
	const wrap = (mark: string) => {
		const selected = value.slice(start, end) || '';
		const inner = selected || 'text';
		return { value: `${value.slice(0, start)}${mark}${inner}${mark}${value.slice(end)}`, start: start + mark.length, end: start + mark.length + inner.length };
	};
	if (format === 'bold') return wrap('**');
	if (format === 'italic') return wrap('*');
	if (format === 'underline') return wrap('__');
	if (format === 'code') {
		const selected = value.slice(start, end);
		if (selected.includes('\n')) {
			const inner = selected || 'code';
			const open = '```\n';
			const close = '\n```';
			return { value: `${value.slice(0, start)}${open}${inner}${close}${value.slice(end)}`, start: start + open.length, end: start + open.length + inner.length };
		}
		return wrap('`');
	}
	// Line formats work on whole lines touched by the selection.
	const lineStart = start === 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
	// A selection that ends right after a line break does not include the next line.
	const stop = end > start && value[end - 1] === '\n' ? end - 1 : end;
	const nextBreak = value.indexOf('\n', stop);
	const lineEnd = nextBreak === -1 ? value.length : nextBreak;
	const lines = value.slice(lineStart, lineEnd).split('\n');
	const strip = (line: string) => line.replace(/^(#{2,3} |[-*] |\d+\. )/, '');
	const prefixed = lines.map((line, index) => `${format === 'h2' ? '## ' : format === 'h3' ? '### ' : format === 'bullets' ? '- ' : `${index + 1}. `}${strip(line)}`).join('\n');
	return { value: `${value.slice(0, lineStart)}${prefixed}${value.slice(lineEnd)}`, start: lineStart, end: lineStart + prefixed.length };
}
