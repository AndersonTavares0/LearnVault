import { formatCategoryName } from './catalog';
import { tr } from './i18n';
import { normalizeForSearch } from './search';
import type { FileEntry } from './transport';

/** More materials than this are grouped by folder; fewer stay one plain list. */
export const GROUP_FROM = 12;

export type MaterialGroup = { key: string; label: string; files: FileEntry[] };

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export type MaterialKind = 'pdf' | 'zip' | 'anki' | 'notes' | 'other' | 'minor';

const extensionOf = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');
const stem = (name: string) => (name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name);
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * What a support file is for studying. "minor" files are scaffolding that scanned course folders
 * repeat in every lesson: cover images, link shortcuts, subtitle tracks and per-lesson description pages.
 */
export function materialKind(file: FileEntry): MaterialKind {
	const ext = extensionOf(file.name);
	const base = plain(stem(file.name)).trim();
	if (['url', 'webloc', 'lnk', 'desktop'].includes(ext)) return 'minor';
	if (['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext) && /^(poster|cover|folder|thumb|thumbnail|capa|banner|front|background)$/.test(base)) return 'minor';
	if (['html', 'htm'].includes(ext) && /^(descricao|description)\b/.test(base)) return 'minor';
	if (['vtt', 'srt', 'ass', 'ssa'].includes(ext)) return 'minor';
	if (ext === 'pdf') return 'pdf';
	if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return 'zip';
	if (['apkg', 'colpkg'].includes(ext)) return 'anki';
	if (['md', 'markdown', 'txt'].includes(ext)) return 'notes';
	return 'other';
}

const RANK: MaterialKind[] = ['pdf', 'zip', 'anki', 'notes', 'other', 'minor'];
const materialRank = (file: FileEntry) => RANK.indexOf(materialKind(file));

/** Minor files are hidden by default behind "Show all files"; nothing is ever removed. */
export const isMinorMaterial = (file: FileEntry) => materialKind(file) === 'minor';

/** The type label shown beside a file name: a known kind, else its extension. */
export function materialTypeLabel(file: FileEntry): string {
	const kind = materialKind(file);
	if (kind === 'anki') return tr('Anki deck', 'Baralho Anki');
	if (kind === 'notes' && extensionOf(file.name) !== 'txt') return tr('Notes', 'Notas');
	return extensionOf(file.name).toUpperCase() || tr('File', 'Arquivo');
}

/** "12 PDFs · 3 ZIP · 1 Anki deck": counts of the useful files by type, most useful first. */
export function summarizeMaterials(files: FileEntry[]): string {
	const counts = new Map<MaterialKind, number>();
	for (const file of files) counts.set(materialKind(file), (counts.get(materialKind(file)) ?? 0) + 1);
	const n = (kind: MaterialKind) => counts.get(kind) ?? 0;
	const parts: [MaterialKind, string, string][] = [
		['pdf', 'PDF', 'PDFs'], ['zip', 'ZIP', 'ZIP'], ['anki', tr('Anki deck', 'baralho Anki'), tr('Anki decks', 'baralhos Anki')],
		['notes', tr('note', 'nota'), tr('notes', 'notas')], ['other', tr('other file', 'outro arquivo'), tr('other files', 'outros arquivos')]
	];
	const text = parts.filter(([kind]) => n(kind) > 0).map(([kind, one, many]) => `${n(kind)} ${n(kind) === 1 ? one : many}`);
	if (text.length === 0) return tr(`${files.length} minor files`, `${files.length} arquivos secundários`);
	return text.join(' · ');
}

const folderOf = (path: string) => path.split('/').slice(0, -1);

/**
 * Materials grouped by the folder they live in, in natural order ("2" before "10"). The folders
 * every file shares are left out of the label, so a group reads "03 Calculus / 02 Limits" and not
 * the whole path. Files at the shared root form a group of their own, with an empty label.
 */
export function groupMaterials(files: FileEntry[]): MaterialGroup[] {
	const folders = files.map((file) => folderOf(file.path));
	let shared = folders[0]?.length ?? 0;
	for (const folder of folders) {
		let at = 0;
		while (at < shared && at < folder.length && folder[at] === folders[0][at]) at += 1;
		shared = at;
	}
	const groups = new Map<string, MaterialGroup>();
	files.forEach((file, index) => {
		const key = folders[index].join('/');
		const group = groups.get(key) ?? { key, label: folders[index].slice(shared).map(formatCategoryName).join(' / '), files: [] };
		group.files.push(file);
		groups.set(key, group);
	});
	return [...groups.values()]
		.map((group) => ({ ...group, files: group.files.sort((a, b) => materialRank(a) - materialRank(b) || natural.compare(a.name, b.name)) }))
		.sort((a, b) => natural.compare(a.key, b.key));
}

/** The files whose name or folder holds every word of `query`, ignoring case and accents. */
export function filterMaterials(files: FileEntry[], query: string): FileEntry[] {
	const words = normalizeForSearch(query).split(/\s+/).filter(Boolean);
	if (words.length === 0) return files;
	return files.filter((file) => {
		const text = normalizeForSearch(file.path);
		return words.every((word) => text.includes(word));
	});
}
