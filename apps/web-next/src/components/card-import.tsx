import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, TriangleAlert, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import {
	MAX_IMPORT_CARDS,
	countMultiClozeNotes,
	expandMultiClozeCards,
	isApkgFile,
	parseCardsWithColumns,
	type ParsedCardsResult
} from '@/lib/cards';
import { tr } from '@/lib/i18n';
import { transport, type Flashcard } from '@/lib/transport';
import { cn } from '@/lib/utils';

export type CourseOption = { courseId: string; title: string; lessons: { mediaId: string; title: string }[] };

/** The review query the cards live under; an import adds to it without waiting for a refetch. */
const CARDS = ['flashcards', 'all'] as const;
const PREVIEW_ROWS = 50;
const SELECT = 'block h-9 w-full min-w-0 truncate rounded-[7px] border border-input bg-card px-2 text-[13px] pointer-coarse:h-11';

type Role = 'front' | 'back' | 'ignore';
type Duplicates = 'skip' | 'keep';
type Batch = { items: { front: string; back: string }[]; mediaId: string; saved: number; overLimit: number };

function formatLabel(format: ParsedCardsResult['format']): string {
	switch (format) {
		case 'anki-tsv': return tr('Anki TSV', 'Anki TSV');
		case 'anki-cloze': return tr('Anki Cloze', 'Anki Cloze');
		case 'delimited': return tr('CSV/Delimited', 'CSV/Delimitado');
	}
}

const roleLabel = (role: Role, tags: boolean) => (role === 'front' ? tr('Front', 'Frente') : role === 'back' ? tr('Back', 'Verso') : tags ? tr('Ignore (tags)', 'Ignorar (tags)') : tr('Ignore', 'Ignorar'));
const key = (card: { front: string; back: string }) => `${card.front.trim().replace(/\s+/g, ' ')}\0${card.back.trim().replace(/\s+/g, ' ')}`;

/**
 * Import cards in three steps: pick or paste a file, choose what each column becomes and check the
 * preview, then see what was saved. Parsing happens here; the cards go out one by one through
 * `createFlashcard`, as the lesson's own "new card" does.
 */
export function CardImportDialog({ open, onOpenChange, courses, fixedCourse, existingCards, onImported }: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	courses?: CourseOption[];
	fixedCourse?: { title: string; lessons: { mediaId: string; title: string }[] };
	existingCards: Flashcard[];
	onImported?: () => void;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent showCloseButton={false} className="gap-0 p-0 sm:max-w-[820px]">
				<ImportSteps courses={courses} fixedCourse={fixedCourse} existingCards={existingCards} onImported={onImported} onClose={() => onOpenChange(false)} />
			</DialogContent>
		</Dialog>
	);
}

function ImportSteps({ courses, fixedCourse, existingCards, onImported, onClose }: {
	courses?: CourseOption[];
	fixedCourse?: { title: string; lessons: { mediaId: string; title: string }[] };
	existingCards: Flashcard[];
	onImported?: () => void;
	onClose: () => void;
}) {
	const client = useQueryClient();
	const [courseId, setCourseId] = useState(courses?.[0]?.courseId ?? '');
	const course = fixedCourse ?? courses?.find((item) => item.courseId === courseId) ?? courses?.[0];
	const lessons = useMemo(() => course?.lessons ?? [], [course]);
	const [mediaChoice, setMediaChoice] = useState('');
	const mediaId = mediaChoice && lessons.some((lesson) => lesson.mediaId === mediaChoice) ? mediaChoice : (lessons[0]?.mediaId ?? '');

	const [step, setStep] = useState<1 | 2 | 3>(1);
	const [rawText, setRawText] = useState('');
	const [fileName, setFileName] = useState('');
	const [pasteOpen, setPasteOpen] = useState(false);
	const [apkg, setApkg] = useState(false);
	const [dragging, setDragging] = useState(false);
	const [roles, setRoles] = useState<Role[] | null>(null);
	const [duplicates, setDuplicates] = useState<Duplicates>('skip');
	const [splitCloze, setSplitCloze] = useState(true);
	const [overrides, setOverrides] = useState<Map<number, boolean>>(new Map());
	const [interrupted, setInterrupted] = useState<Batch | null>(null);
	const [summary, setSummary] = useState<{ saved: number; overLimit: number } | null>(null);
	const fileInput = useRef<HTMLInputElement>(null);
	const retry = useRef<HTMLButtonElement>(null);

	const detected = useMemo(() => (rawText.trim() ? parseCardsWithColumns(rawText) : null), [rawText]);
	const columnCount = detected?.columnCount ?? 0;
	const shownRoles: Role[] = roles ?? Array.from({ length: columnCount }, (_, index) => (index === detected?.columns.front ? 'front' : index === detected?.columns.back ? 'back' : 'ignore'));
	const frontMissing = !shownRoles.includes('front');
	const parsed = useMemo(() => {
		if (!detected) return null;
		if (!roles || !roles.includes('front')) return detected;
		return parseCardsWithColumns(rawText, { front: roles.indexOf('front'), back: roles.includes('back') ? roles.indexOf('back') : null });
	}, [detected, roles, rawText]);

	const multiCloze = useMemo(() => (parsed ? countMultiClozeNotes(parsed.cards) : 0), [parsed]);
	const cards = useMemo(() => (parsed ? (splitCloze && multiCloze > 0 ? expandMultiClozeCards(parsed.cards) : parsed.cards) : []), [parsed, splitCloze, multiCloze]);
	const rows = useMemo(() => {
		const seen = new Set(existingCards.map(key));
		return cards.map((card) => { const duplicate = seen.has(key(card)); seen.add(key(card)); return { card, duplicate }; });
	}, [cards, existingCards]);
	const included = (index: number) => overrides.get(index) ?? (duplicates === 'keep' || !rows[index].duplicate);
	const chosen = rows.flatMap((row, index) => (included(index) ? [row.card] : []));
	const batch = chosen.slice(0, MAX_IMPORT_CARDS);
	const overLimit = chosen.length - batch.length;
	const duplicateCount = rows.filter((row) => row.duplicate).length;
	const invalidCount = parsed?.invalid.length ?? 0;

	const showRetry = interrupted !== null;
	useEffect(() => { if (showRetry) retry.current?.focus(); }, [showRetry]);

	const send = useMutation({
		mutationFn: async (attempt: Batch) => {
			const added: Flashcard[] = [];
			for (const item of attempt.items) {
				try { added.push(await transport.createFlashcard(attempt.mediaId, item.front, item.back, null)); } catch { break; }
			}
			return added;
		},
		onSuccess: (added, attempt) => {
			const saved = attempt.saved + added.length;
			const finished = added.length === attempt.items.length;
			setInterrupted(finished ? null : { ...attempt, saved, items: attempt.items.slice(added.length) });
			if (added.length) {
				const ids = new Set(added.map((card) => card.cardId));
				client.setQueryData<Flashcard[]>(CARDS, (list = []) => [...added, ...list.filter((card) => !ids.has(card.cardId))]);
				void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			}
			if (!finished) return;
			onImported?.();
			setSummary({ saved, overLimit: attempt.overLimit });
			setStep(3);
		}
	});

	const load = (text: string, name: string) => {
		setRawText(text);
		setFileName(name);
		setApkg(false);
		setRoles(null);
		setOverrides(new Map());
		send.reset();
	};
	const loadFile = async (file: File) => {
		const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
		if (isApkgFile(file.name, head)) { load('', file.name); setApkg(true); return; }
		const text = await file.text();
		load(text, file.name);
		if (text.trim()) setStep(2);
	};
	const onPick = (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = '';
		if (file) void loadFile(file);
	};
	const onDrop = (event: DragEvent<HTMLElement>) => {
		event.preventDefault();
		setDragging(false);
		const file = event.dataTransfer.files?.[0];
		if (file) void loadFile(file);
	};
	const setRole = (column: number, role: Role) => {
		const next = shownRoles.map((current, index) => (index === column ? role : role !== 'ignore' && current === role ? 'ignore' : current));
		setRoles(next);
		setOverrides(new Map());
	};
	const stepNames = [tr('File', 'Arquivo'), tr('Columns and preview', 'Colunas e prévia'), tr('Done', 'Pronto')];
	const importing = send.isPending;

	return (
		<>
			<header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-[22px] py-[18px]">
				<DialogTitle className="text-[17px] font-semibold">{tr('Import cards', 'Importar cartões')}</DialogTitle>
				<DialogDescription className="sr-only">{tr('Choose a file, check how its columns become cards, then import.', 'Escolha um arquivo, confira como as colunas viram cartões e importe.')}</DialogDescription>
				<ol aria-label={tr('Steps', 'Passos')} className="flex flex-wrap items-center gap-1.5 text-[13px] sm:ml-4">
					{stepNames.map((name, index) => (
						<li key={name} aria-current={step === index + 1 ? 'step' : undefined} className={cn('flex items-center gap-1.5', step === index + 1 ? 'font-semibold' : step > index + 1 ? 'text-foreground' : 'text-muted-foreground')}>
							{index > 0 && <span aria-hidden="true" className="mr-1.5 text-border-strong">—</span>}
							{step > index + 1 && <Check className="size-[15px]" aria-hidden="true" />}
							{name}
						</li>
					))}
				</ol>
				<Button type="button" variant="ghost" size="icon-sm" className="ml-auto" aria-label={tr('Close', 'Fechar')} disabled={importing} onClick={onClose}>
					<span aria-hidden="true" className="text-lg leading-none">×</span>
				</Button>
			</header>

			<div className="max-h-[calc(100dvh-14rem)] space-y-[18px] overflow-y-auto px-[22px] py-5">
				{interrupted && (
					<div className="space-y-3 rounded-[10px] border border-border bg-muted/50 p-3.5 text-sm">
						<p role="alert" className="text-destructive">{tr(`Import stopped. Saved: ${interrupted.saved}. Still to import: ${interrupted.items.length}.`, `A importação parou. Salvos: ${interrupted.saved}. Ainda por importar: ${interrupted.items.length}.`)}</p>
						<div className="flex flex-wrap gap-2">
							<Button ref={retry} type="button" disabled={importing} onClick={() => send.mutate(interrupted)}>{importing ? tr('Importing…', 'Importando…') : tr('Retry remaining cards', 'Tentar importar os restantes')}</Button>
							<Button type="button" variant="ghost" disabled={importing} onClick={() => { const saved = interrupted.saved; setInterrupted(null); if (saved) { setSummary({ saved, overLimit: 0 }); setStep(3); onImported?.(); } }}>
								{interrupted.saved ? tr('Discard remaining cards', 'Descartar cartões restantes') : tr('Back to preview', 'Voltar à prévia')}
							</Button>
						</div>
					</div>
				)}

				{step === 1 && (
					<fieldset onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop} className={cn('min-w-0 space-y-4 rounded-[10px] border border-dashed border-border-strong p-5 transition-colors', dragging && 'border-primary bg-muted/60')}>
						<legend className="sr-only">{tr('Card file', 'Arquivo de cartões')}</legend>
						<p className="text-sm text-muted-foreground">{tr('Drop or import Anki (.txt, .tsv), CSV/semicolon, Front :: Back, or Cloze ({{c1::…}}).', 'Solte ou importe Anki (.txt, .tsv), CSV/ponto e vírgula, Frente :: Verso ou Cloze ({{c1::…}}).')}</p>
						<div className="flex flex-wrap items-center gap-2">
							<input ref={fileInput} type="file" accept=".txt,.tsv,.csv,.apkg,.colpkg,text/plain,text/csv,text/tab-separated-values" className="sr-only" tabIndex={-1} aria-label={tr('Card file to import', 'Arquivo de cartões para importar')} onChange={onPick} />
							<Button type="button" variant="outline" onClick={() => fileInput.current?.click()}><Upload aria-hidden="true" />{tr('Choose file', 'Escolher arquivo')}</Button>
							<Button type="button" variant={pasteOpen ? 'secondary' : 'outline'} aria-expanded={pasteOpen} onClick={() => setPasteOpen((value) => !value)}>{tr('Paste from Anki', 'Colar do Anki')}</Button>
						</div>
						{pasteOpen && (
							<div className="space-y-1.5">
								<Label htmlFor="card-import-paste">{tr('Paste Anki export or delimited lines', 'Cole exportação do Anki ou linhas delimitadas')}</Label>
								<textarea id="card-import-paste" rows={6} value={rawText} onChange={(event) => load(event.target.value, '')} placeholder={tr('Front<tab>Back, Front :: Back, Front;Back, or {{c1::Cloze}}', 'Frente<tab>Verso, Frente :: Verso, Frente;Verso ou {{c1::Cloze}}')} className="w-full rounded-lg border border-input bg-background p-2.5 font-mono text-xs leading-relaxed" />
								{rawText.trim() && parsed && parsed.cards.length === 0 && (
									<p className="text-sm text-muted-foreground">{tr('No cards found. Use one card per line: front, a tab (or comma/semicolon/::), then back, or Anki Cloze {{c1::…}}.', 'Nenhum cartão encontrado. Use um cartão por linha: frente, tabulação (ou vírgula/ponto e vírgula/::) e verso, ou Cloze {{c1::…}}.')}</p>
								)}
							</div>
						)}
						{apkg && (
							<div role="alert" className="flex items-start gap-3 rounded-[10px] bg-due-soft p-3.5 text-sm text-due-text">
								<TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
								<div className="space-y-1">
									<p className="font-semibold">{tr(`“${fileName}” is a compressed Anki package (.apkg).`, `“${fileName}” é um pacote Anki compactado (.apkg).`)}</p>
									<p>{tr('In Anki, open the deck and use Export › Notes in Plain Text (.txt). Then drop that file here.', 'No Anki, abra o baralho e use Exportar › Notas em texto simples (.txt). Depois traga esse arquivo para cá.')}</p>
								</div>
							</div>
						)}
					</fieldset>
				)}

				{step === 2 && parsed && (
					<>
						<div className="flex flex-wrap items-center gap-3 rounded-[10px] bg-muted/60 px-3.5 py-3">
							<span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-card font-mono text-[11px] text-secondary-foreground">{(fileName.split('.').pop() || 'TXT').slice(0, 4).toUpperCase()}</span>
							<div className="min-w-0 flex-1">
								<p className="truncate font-medium">{fileName || tr('Pasted text', 'Texto colado')}</p>
								<p className="text-xs text-muted-foreground">
									{tr(`${cards.length + invalidCount} rows · ${formatLabel(parsed.format)}`, `${cards.length + invalidCount} linhas · ${formatLabel(parsed.format)}`)}
									{parsed.deckName && ` · ${tr(`Deck: ${parsed.deckName}`, `Baralho: ${parsed.deckName}`)}`}
								</p>
							</div>
							<Button type="button" variant="ghost" disabled={importing} onClick={() => { load('', ''); setStep(1); }}>{tr('Change file', 'Trocar arquivo')}</Button>
						</div>

						<div className="grid gap-3.5 sm:grid-cols-3">
							{shownRoles.map((role, index) => (
								<div key={index} className="space-y-1.5">
									<Label htmlFor={`card-import-col-${index}`} className="text-xs font-normal text-muted-foreground">{tr(`Column ${index + 1} becomes`, `Coluna ${index + 1} vira`)}</Label>
									<select id={`card-import-col-${index}`} value={role} onChange={(event) => setRole(index, event.target.value as Role)} className={SELECT}>
										{(['front', 'back', 'ignore'] as const).map((option) => <option key={option} value={option}>{roleLabel(option, index === parsed.tagsColumn)}</option>)}
									</select>
								</div>
							))}
						</div>
						{frontMissing && <p role="alert" className="text-sm text-destructive">{tr('Choose which column becomes the front.', 'Escolha qual coluna vira a frente.')}</p>}

						<div className="flex flex-wrap items-end gap-3.5">
							{!fixedCourse && courses && courses.length > 0 && (
								<div className="w-full space-y-1.5 sm:w-[380px]">
									<Label htmlFor="card-import-course" className="text-xs font-normal text-muted-foreground">{tr('Target deck', 'Baralho de destino')}</Label>
									<select id="card-import-course" aria-label={tr('Course for imported cards', 'Curso para cartões importados')} value={courseId || (courses?.[0]?.courseId ?? '')} onChange={(event) => { setCourseId(event.target.value); setMediaChoice(''); }} className={SELECT}>
										{courses.map((item) => <option key={item.courseId} value={item.courseId}>{item.title}</option>)}
									</select>
								</div>
							)}
							{lessons.length > 1 && (
								<div className="w-full space-y-1.5 sm:w-[380px]">
									<Label htmlFor="card-import-lesson" className="text-xs font-normal text-muted-foreground">{tr('Target lesson', 'Aula de destino')}</Label>
									<select id="card-import-lesson" aria-label={tr('Lesson for imported cards', 'Aula para cartões importados')} value={mediaId} onChange={(event) => setMediaChoice(event.target.value)} className={SELECT}>
										{lessons.map((lesson) => <option key={lesson.mediaId} value={lesson.mediaId}>{lesson.title}</option>)}
									</select>
								</div>
							)}
						</div>

						<div className="overflow-hidden rounded-[10px] border border-border">
							<p className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-3 py-2.5 text-[13px]">
								<span><b className="font-mono font-medium">{chosen.length}</b> {tr('new', chosen.length === 1 ? 'novo' : 'novos')}</span>
								<span className="text-due-text"><b className="font-mono font-medium">{duplicateCount}</b> {tr('already exist', 'já existem')}</span>
								<span className="text-destructive"><b className="font-mono font-medium">{invalidCount}</b> {tr('with errors', 'com erro')}</span>
								<span className="ml-auto text-muted-foreground">{tr(`showing ${Math.min(PREVIEW_ROWS, rows.length + invalidCount)} of ${rows.length + invalidCount}`, `mostrando ${Math.min(PREVIEW_ROWS, rows.length + invalidCount)} de ${rows.length + invalidCount}`)}</span>
							</p>
							<div className="max-h-72 overflow-auto">
								<table aria-label={tr('Import preview', 'Prévia da importação')} className="w-full table-fixed border-collapse text-[13px]">
									<thead>
										<tr className="text-left text-xs font-medium text-muted-foreground">
											<th className="w-[38px] border-b border-border px-2.5 py-2"><span className="sr-only">{tr('Include', 'Incluir')}</span></th>
											<th className="border-b border-border px-2.5 py-2 font-medium">{tr('Front', 'Frente')}</th>
											<th className="border-b border-border px-2.5 py-2 font-medium">{tr('Back', 'Verso')}</th>
											<th className="w-[130px] border-b border-border px-2.5 py-2 font-medium">{tr('Status', 'Situação')}</th>
										</tr>
									</thead>
									<tbody>
										{rows.slice(0, PREVIEW_ROWS).map((row, index) => (
											<tr key={index} className="h-10 border-b border-[var(--study-rule)] last:border-b-0">
												<td className="px-2.5"><input type="checkbox" aria-label={tr('Include row', 'Incluir linha')} checked={included(index)} onChange={(event) => setOverrides(new Map(overrides).set(index, event.target.checked))} className="size-[15px] accent-[var(--primary)]" /></td>
												<td className="truncate px-2.5">{row.card.front}</td>
												<td className="truncate px-2.5 text-secondary-foreground">{row.card.back}</td>
												<td className={cn('px-2.5 text-xs font-medium', row.duplicate && 'text-due-text')}>{row.duplicate ? tr('Already exists', 'Já existe') : row.card.cloze ? tr('New · Cloze', 'Novo · Cloze') : tr('New', 'Novo')}</td>
											</tr>
										))}
										{parsed.invalid.slice(0, Math.max(0, PREVIEW_ROWS - rows.length)).map((issue, index) => (
											<tr key={`invalid-${index}`} className="h-10 border-b border-[var(--study-rule)] last:border-b-0">
												<td className="px-2.5"><input type="checkbox" disabled aria-label={tr('Row left out', 'Linha ignorada')} className="size-[15px]" /></td>
												<td className="truncate px-2.5">{issue.front}</td>
												<td className="truncate px-2.5 text-secondary-foreground">{issue.back || (issue.reason === 'front' ? tr('Empty front', 'Frente vazia') : '')}</td>
												<td className="px-2.5 text-xs font-medium text-destructive">{issue.reason === 'front' ? tr('Error: empty front', 'Erro: frente vazia') : tr('Error: empty back', 'Erro: verso vazio')}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						</div>
						{cards.length === 0 && invalidCount === 0 && <p className="text-sm text-muted-foreground">{tr('No cards found. Use one card per line: front, a tab (or comma/semicolon/::), then back, or Anki Cloze {{c1::…}}.', 'Nenhum cartão encontrado. Use um cartão por linha: frente, tabulação (ou vírgula/ponto e vírgula/::) e verso, ou Cloze {{c1::…}}.')}</p>}

						<div className="flex flex-wrap items-center gap-x-[18px] gap-y-1 text-[13px]">
							<fieldset className="flex flex-wrap items-center gap-x-[18px]">
								<legend className="float-left mr-1.5 text-muted-foreground">{tr('Duplicates:', 'Repetidos:')}</legend>
								{([['skip', tr('Skip', 'Pular')], ['keep', tr('Import anyway', 'Importar mesmo assim')]] as const).map(([value, label]) => (
									<label key={value} className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 pointer-coarse:min-h-11"><input type="radio" name="card-import-duplicates" checked={duplicates === value} onChange={() => { setDuplicates(value); setOverrides(new Map()); }} className="accent-[var(--primary)]" />{label}</label>
								))}
							</fieldset>
							{multiCloze > 0 && (
								<label className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 pointer-coarse:min-h-11"><input type="checkbox" checked={splitCloze} onChange={(event) => { setSplitCloze(event.target.checked); setOverrides(new Map()); }} className="size-4 accent-[var(--primary)]" />{tr('Split multi-cloze notes', 'Separar notas multi-cloze')}</label>
							)}
						</div>
						{overLimit > 0 && <p className="text-xs text-muted-foreground">{tr(`Up to ${MAX_IMPORT_CARDS} cards can be imported per batch (${overLimit} will be skipped).`, `Até ${MAX_IMPORT_CARDS} cartões podem ser importados por vez (${overLimit} ficarão de fora).`)}</p>}
					</>
				)}

				{step === 3 && summary && (
					<div role="status" className="space-y-1 py-4">
						<p className="text-base font-semibold">{tr(`${summary.saved} ${summary.saved === 1 ? 'card' : 'cards'} imported.${summary.overLimit ? ` ${summary.overLimit} more were left out.` : ''}`, `${summary.saved} ${summary.saved === 1 ? 'cartão importado' : 'cartões importados'}.${summary.overLimit ? ` Outros ${summary.overLimit} ficaram de fora.` : ''}`)}</p>
						<p className="text-sm text-muted-foreground">{tr('They are in the deck now. Anki intervals are not carried over, so every card starts as new.', 'Eles já estão no baralho. Os intervalos do Anki não são trazidos, então todo cartão começa como novo.')}</p>
					</div>
				)}
			</div>

			<footer className="flex flex-wrap items-center gap-2 border-t border-border px-[22px] py-3.5">
				{step === 2 && <span className="mr-auto text-xs text-muted-foreground">{tr(`The ${batch.length} enter as new; Anki intervals are not carried over.`, `Os ${batch.length} entram como novos; os intervalos do Anki não são trazidos.`)}</span>}
				{step === 1 && (
					<>
						<Button type="button" variant="outline" className="ml-auto" onClick={onClose}>{tr('Cancel', 'Cancelar')}</Button>
						<Button type="button" disabled={!detected || detected.cards.length + detected.invalid.length === 0} onClick={() => setStep(2)}>{tr('Continue', 'Continuar')}</Button>
					</>
				)}
				{step === 2 && (
					<>
						<Button type="button" variant="outline" disabled={importing} onClick={() => setStep(1)}>{tr('Back', 'Voltar')}</Button>
						<Button type="button" disabled={batch.length === 0 || importing || frontMissing || !mediaId} onClick={() => send.mutate({ items: batch, mediaId, saved: 0, overLimit })}>
							{importing ? tr('Importing…', 'Importando…') : tr(`Import ${batch.length} ${batch.length === 1 ? 'card' : 'cards'}`, `Importar ${batch.length} ${batch.length === 1 ? 'cartão' : 'cartões'}`)}
						</Button>
					</>
				)}
				{step === 3 && <Button type="button" className="ml-auto" onClick={onClose}>{tr('Done', 'Concluir')}</Button>}
			</footer>
		</>
	);
}

/** The deck page's own import: a button that opens the dialog for that course's lessons. */
export function CardImportButton({ fixedCourse, existingCards, onImported }: { fixedCourse: { title: string; lessons: { mediaId: string; title: string }[] }; existingCards: Flashcard[]; onImported?: () => void }) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button type="button" variant="outline" aria-haspopup="dialog" onClick={() => setOpen(true)}><Upload aria-hidden="true" />{tr('Import cards', 'Importar cartões')}</Button>
			<CardImportDialog open={open} onOpenChange={setOpen} fixedCourse={fixedCourse} existingCards={existingCards} onImported={onImported} />
		</>
	);
}
