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
	| { kind: 'list'; ordered: boolean; items: Inline[][] }
	| { kind: 'code'; language?: string; code: string };

export type DocumentListItem = { inlines: Inline[]; checked?: boolean; children?: DocumentListBlock };
export type DocumentListBlock = { kind: 'list'; ordered: boolean; items: DocumentListItem[] };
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

// Inline code runs first so markers inside code stay literal.
// Underline needs a boundary on both sides, so a name like __init__ or snake__case stays as typed.
const TOKEN = /(`[^`\n]+`|!\[[^\]\n]*\]\((?:[^()\s\n]+|\([^()\s\n]*\))+\)|\[[^\]\n]+\]\((?:[^()\s\n]+|\([^()\s\n]*\))+\)|\*\*[^*\n]+\*\*|(?<![\p{L}\p{N}_])__[^_\n]+__(?![\p{L}\p{N}_])|\*[^*\s\n][^*\n]*\*)/gu;

export function parseInline(text: string): Inline[] {
	return text.split(TOKEN).filter(Boolean).map((part) => {
		if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return { text: part.slice(1, -1), code: true };
		if (part.startsWith('![') && part.endsWith(')')) {
			const match = /^!\[([^\]\n]*)\]\((.+)\)$/.exec(part);
			if (match) return { text: match[1].trim(), image: true };
		}
		if (part.startsWith('[') && part.endsWith(')')) {
			const match = /^\[([^\]\n]+)\]\((.+)\)$/.exec(part);
			if (match) {
				const href = safeHref(match[2]);
				return href ? { text: match[1], href } : { text: match[1] };
			}
		}
		if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return { text: part.slice(2, -2), bold: true };
		if (part.startsWith('__') && part.endsWith('__') && part.length > 4) return { text: part.slice(2, -2), underline: true };
		if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return { text: part.slice(1, -1), italic: true };
		return { text: part };
	});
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
		const numbered = /^\d+\. (.+)$/.exec(line);
		const last = blocks.at(-1);
		if (heading) blocks.push({ kind: 'heading', level: heading[1].length as 2 | 3, inlines: parseInline(heading[2]) });
		else if (bullet || numbered) {
			const ordered = Boolean(numbered);
			const item = parseInline((bullet ?? numbered)![1]);
			if (last?.kind === 'list' && last.ordered === ordered) last.items.push(item);
			else blocks.push({ kind: 'list', ordered, items: [item] });
		} else if (line.trim() === '') {
			blocks.push({ kind: 'paragraph', lines: [] });
		} else if (last?.kind === 'paragraph' && last.lines.length > 0) last.lines.push(parseInline(line));
		else if (last?.kind === 'paragraph') last.lines.push(parseInline(line));
		else blocks.push({ kind: 'paragraph', lines: [parseInline(line)] });
	}
	if (fence) blocks.push({ kind: 'code', ...(fence.language ? { language: fence.language } : {}), code: fence.lines.join('\n') });
	return blocks.filter((block) => block.kind !== 'paragraph' || block.lines.length > 0);
}

const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const RULE_LINE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const LIST_LINE = /^([ \t]*)(?:([-*+])|(\d+)\.) (.+)$/;
const TASK_PREFIX = /^\[([ xX])\] (.*)$/;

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
		if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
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
			if (top && indent > top.indent) {
				const parentItem = top.list.items.at(-1);
				if (parentItem) {
					const childList: DocumentListBlock = parentItem.children && parentItem.children.ordered === ordered
						? parentItem.children
						: { kind: 'list', ordered, items: [] };
					parentItem.children = childList;
					childList.items.push(item);
					listStack.push({ indent, list: childList });
				} else {
					top.list.items.push(item);
				}
			} else if (top && top.list.ordered === ordered) {
				top.list.items.push(item);
			} else {
				const root: DocumentListBlock = { kind: 'list', ordered, items: [item] };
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
	return list.items.map((item) => [inlinePlain(item.inlines), item.children ? listPlain(item.children) : ''].filter(Boolean).join(' · ')).join(' · ');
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
