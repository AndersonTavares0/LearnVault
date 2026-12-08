/** Pure helpers for the command palette: subtitle cues, transcript hits and client-side actions. */

export type Cue = { start: number; text: string };

const fold = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const stamp = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})\s*-->/;

/** Removes `<...>` cue markup in a single pass so nested or unclosed `<` cannot survive. */
function stripTags(input: string): string {
	let out = '';
	let depth = 0;
	for (const ch of input) {
		if (ch === '<') {
			depth += 1;
		} else if (ch === '>') {
			if (depth > 0) depth -= 1;
		} else if (depth === 0) {
			out += ch;
		}
	}
	return out;
}

/** Reads WebVTT or SRT text into cues; tags and numbering lines are dropped. */
export function parseCues(raw: string): Cue[] {
	const cues: Cue[] = [];
	for (const block of raw.replace(/\r/g, '').split(/\n{2,}/)) {
		const lines = block.split('\n');
		const at = lines.findIndex((line) => stamp.test(line));
		if (at < 0) continue;
		const match = stamp.exec(lines[at])!;
		const start = Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
		const text = stripTags(lines.slice(at + 1).join(' ')).replace(/\s+/g, ' ').trim();
		if (text) cues.push({ start, text });
	}
	return cues;
}

/** Cues that contain every word of the query (accent and case blind). */
export function searchCues(cues: readonly Cue[], query: string, limit = 3): Cue[] {
	const words = fold(query).split(/\s+/).filter(Boolean);
	if (words.length === 0) return [];
	return cues.filter((cue) => {
		const text = fold(cue.text);
		return words.every((word) => text.includes(word));
	}).slice(0, limit);
}

export type PaletteAction = { id: string; label: string; keywords: string; keys?: string[] };

/** `> text` shows actions only; otherwise actions whose label or keywords contain every word. */
export function matchActions(actions: readonly PaletteAction[], query: string): { only: boolean; actions: PaletteAction[] } {
	const only = query.trimStart().startsWith('>');
	const words = fold(only ? query.trimStart().slice(1) : query).split(/\s+/).filter(Boolean);
	if (words.length === 0) return { only, actions: only ? [...actions] : [] };
	return { only, actions: actions.filter((action) => words.every((word) => fold(`${action.label} ${action.keywords}`).includes(word))) };
}

/** Splits `text` into plain and matched runs for the words of `query` (case blind), so titles can be highlighted like FTS snippets. */
export function highlightParts(text: string, query: string): { text: string; marked: boolean }[] {
	const words = [...new Set(query.trim().replace(/^>/, '').split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length);
	if (words.length === 0) return [{ text, marked: false }];
	const pattern = new RegExp(`(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
	return text.split(pattern).map((part, index) => ({ text: part, marked: index % 2 === 1 })).filter((part) => part.text);
}
