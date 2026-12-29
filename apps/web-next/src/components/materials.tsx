import { BookOpen, ChevronRight, Download, ExternalLink, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { TextReader } from '@/components/player/text-reader';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { tr } from '@/lib/i18n';
import { filterMaterials, GROUP_FROM, groupMaterials, isMinorMaterial, materialKind, materialTypeLabel } from '@/lib/materials';
import { isTextFile } from '@/lib/text-lesson';
import { fileStatus, transport, type FileEntry } from '@/lib/transport';

function MaterialRow({ file, courseId, onOpenText }: { file: FileEntry; courseId: string; onOpenText: (file: FileEntry) => void }) {
	const url = file.availability?.trim().toLowerCase() === 'missing' ? null : transport.mediaUrl(file, courseId);
	const status = fileStatus(file);
	const isAnki = materialKind(file) === 'anki';
	const isPdf = /\.pdf$/i.test(file.name);
	const isText = isTextFile(file);
	return (
		<li className="flex min-h-12 items-center gap-3 px-2 py-2 text-sm">
			<span className="min-w-0 flex-1 break-words">
				{file.name.includes('.') ? file.name.slice(0, file.name.lastIndexOf('.')) : file.name}
				<span className="ml-2 text-xs text-muted-foreground">{materialTypeLabel(file)}</span>
				{file.pageCount ? <span className="ml-2 text-xs text-muted-foreground">{file.pageCount} p.</span> : null}
				{status && <span className="ml-2 text-xs text-muted-foreground">({status})</span>}
				{isAnki && <span className="block text-xs text-muted-foreground">{tr('Open in Anki; import text decks (.txt/.tsv) in Review', 'Abra no Anki; importe baralhos em texto (.txt/.tsv) em Revisão')}</span>}
			</span>
			{url && (
				<span className="flex shrink-0 items-center gap-1.5">
					{isPdf && (
						<a href={url} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'outline', size: 'sm' })} aria-label={tr(`Open ${file.name}`, `Abrir ${file.name}`)}>
							<ExternalLink className="size-3.5" aria-hidden="true" />{tr('Open', 'Abrir')}
						</a>
					)}
					{isText && (
						<Button type="button" variant="outline" size="sm" onClick={() => onOpenText(file)} aria-label={tr(`Open ${file.name}`, `Abrir ${file.name}`)}>
							<BookOpen className="size-3.5" aria-hidden="true" />{tr('Open', 'Abrir')}
						</Button>
					)}
					<a href={url} download={file.name} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'outline', size: 'sm' })} aria-label={tr(`Download ${file.name}`, `Baixar ${file.name}`)}>
						<Download aria-hidden="true" /><span className="max-sm:sr-only">{tr('Download', 'Baixar')}</span>
					</a>
				</span>
			)}
		</li>
	);
}

/**
 * Non-media files of a course or lesson, grouped by the folder they live in. Useful study files
 * (PDF, ZIP, Anki decks, notes) come first; cover images, shortcuts and per-lesson description
 * pages are tucked behind "Show all files". Search always covers every file.
 */
export function Materials({ files, courseId }: { files: FileEntry[]; courseId: string }) {
	const [query, setQuery] = useState('');
	const [showAll, setShowAll] = useState(false);
	const [reading, setReading] = useState<FileEntry | null>(null);
	const searching = query.trim().length > 0;
	const minor = useMemo(() => files.filter(isMinorMaterial).length, [files]);
	const everything = showAll || searching || minor === files.length;
	const shown = useMemo(() => filterMaterials(everything ? files : files.filter((file) => !isMinorMaterial(file)), query), [files, query, everything]);
	const groups = useMemo(() => groupMaterials(shown), [shown]);
	if (!files.length) return <p className="text-muted-foreground">{tr('No support materials in this course.', 'Nenhum material de apoio neste curso.')}</p>;
	const list = (items: FileEntry[]) => <ul className="divide-y divide-[var(--study-rule)] border-y border-[var(--study-rule)]">{items.map((file) => <MaterialRow key={file.path} file={file} courseId={courseId} onOpenText={setReading} />)}</ul>;
	return (
		<div className="space-y-4">
			{files.length > GROUP_FROM && (
				<div className="relative max-w-md">
					<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
					<Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} className="pl-9" aria-label={tr('Search materials', 'Buscar materiais')} placeholder={tr('Search materials…', 'Buscar materiais…')} />
				</div>
			)}
			<div className="flex flex-wrap items-center gap-x-4 gap-y-1">
				<p role="status" aria-live="polite" className="text-sm text-muted-foreground">{searching ? tr(`${shown.length} of ${files.length} ${files.length === 1 ? 'file' : 'files'}`, `${shown.length} de ${files.length} ${files.length === 1 ? 'arquivo' : 'arquivos'}`) : tr(`${shown.length} ${shown.length === 1 ? 'file' : 'files'} in ${groups.length} ${groups.length === 1 ? 'folder' : 'folders'}`, `${shown.length} ${shown.length === 1 ? 'arquivo' : 'arquivos'} em ${groups.length} ${groups.length === 1 ? 'pasta' : 'pastas'}`)}</p>
				{minor > 0 && minor < files.length && !searching && (
					<button type="button" aria-pressed={showAll} onClick={() => setShowAll(!showAll)} className="min-h-8 touch:min-h-11 rounded-sm text-sm underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
						{showAll ? tr('Hide minor files', 'Ocultar arquivos secundários') : tr(`Show all files (${minor} minor hidden)`, `Mostrar todos os arquivos (${minor} secundários ocultos)`)}
					</button>
				)}
			</div>
			{groups.length === 0 ? <p className="text-muted-foreground">{tr('No material matches the search.', 'Nenhum material corresponde à busca.')}</p> : groups.length === 1 && !groups[0].label ? (
				list(groups[0].files)
			) : (
				<div className="flex flex-col gap-1">
					{groups.map((group) => (
						<details key={group.key} open={searching || groups.length === 1 || shown.length <= GROUP_FROM} className="group">
							<summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-sm px-2 py-2 text-sm font-medium hover:bg-[var(--sheet-soft)] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
								<ChevronRight className="size-4 shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />
								<span className="min-w-0 flex-1 break-words">{group.label || tr('Course folder', 'Pasta do curso')}</span>
								<span className="text-xs font-normal text-muted-foreground">{group.files.length}</span>
							</summary>
							{list(group.files)}
						</details>
					))}
				</div>
			)}
			<Dialog open={reading !== null} onOpenChange={(open) => { if (!open) setReading(null); }}>
				<DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
					<DialogTitle>{reading?.name}</DialogTitle>
					<DialogDescription className="sr-only">{tr('Read-only course text file.', 'Arquivo de texto do curso, somente leitura.')}</DialogDescription>
					{reading && <TextReader file={reading} courseId={courseId} mediaId={reading.mediaId ?? null} />}
				</DialogContent>
			</Dialog>
		</div>
	);
}
