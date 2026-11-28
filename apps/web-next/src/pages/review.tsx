import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowUpRight, ChevronDown, CircleHelp, Download, Eye, Layers, Pencil, Plus, Search, Trash2, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { CardFace } from '@/components/card-face';
import { ConfirmDelete } from '@/components/confirm-delete';
import { CoursePicker, GONE } from '@/components/course-picker';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useLocale } from '@/hooks/use-locale';
import {
	MAX_IMPORT_CARDS,
	REVIEW_RATINGS,
	cardStage,
	cardsToClozeTsv,
	cardsToMarkdown,
	cardsToTsv,
	countMultiClozeNotes,
	dedupeCards,
	expandMultiClozeCards,
	extractClozeAnswers,
	hasCloze,
	insertCloze,
	isApkgFile,
	parseCardsDetailed,
	previewIntervalLabel,
	ratingLabel,
	type ParsedCardsResult
} from '@/lib/cards';
import { formatCount } from '@/lib/catalog';
import { getLocale, tr } from '@/lib/i18n';
import { formatDuration, studySyncSupported } from '@/lib/player';
import { findCourse, findLessonLocation, href } from '@/lib/router';
import { normalizeForSearch } from '@/lib/search';
import { transport, type CatalogNode, type Flashcard, type ReviewRating } from '@/lib/transport';
import { cn } from '@/lib/utils';
import { useCatalog } from '@/app/data';
import { QueryFailure } from '@/components/query-failure';
import { PageHeader } from '@/app/shell';

const nowSeconds = () => Math.floor(Date.now() / 1000);
const CARDS = ['flashcards', 'all'] as const;
/** The review deck that queues every due card, across courses. */
const ALL = '__all';

type CardStage = ReturnType<typeof cardStage>;
type CourseOption = { courseId: string; title: string; lessons: { mediaId: string; title: string }[] };

function slugify(value: string): string {
	return value
		.normalize('NFD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '') || 'deck';
}

function stageLabel(stage: CardStage): string {
	switch (stage) {
		case 'new': return tr('New', 'Novo');
		case 'due': return tr('Due', 'A vencer');
		case 'learning': return tr('Learning', 'Aprendendo');
		case 'mastered': return tr('Mastered', 'Dominado');
	}
}

function formatLabel(format: ParsedCardsResult['format']): string {
	switch (format) {
		case 'anki-tsv': return tr('Anki TSV', 'Anki TSV');
		case 'anki-cloze': return tr('Anki Cloze', 'Anki Cloze');
		case 'delimited': return tr('CSV/Delimited', 'CSV/Delimitado');
	}
}

function summarizeStages(cards: Flashcard[], now: number): Record<CardStage, number> {
	const counts: Record<CardStage, number> = { new: 0, due: 0, learning: 0, mastered: 0 };
	for (const card of cards) counts[cardStage(card, now)] += 1;
	return counts;
}

function shouldShowBack(front: string, back: string, isReversed: boolean): boolean {
	const trimmed = back.trim();
	if (!trimmed) return false;
	if (isReversed) return trimmed !== front.trim();
	if (!hasCloze(front)) return true;
	const autoBack = extractClozeAnswers(front).map((item) => item.answer).join(' · ').trim();
	return trimmed !== autoBack;
}

function useBlobUrl(content: string | null, mime: string): string | null {
	const url = useMemo(
		() => (content !== null && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(new Blob([content], { type: mime })) : null),
		[content, mime]
	);
	useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
	return url;
}

/** Collects playable lesson `(mediaId, title)` options within a course for card import. */
function collectCourseLessons(nodes: CatalogNode[]): { mediaId: string; title: string }[] {
	const out: { mediaId: string; title: string }[] = [];
	for (const node of nodes) {
		if (node.role === 'lesson') {
			const media = [...node.files, ...node.looseFiles].find((file) => file.kind === 'media' && file.mediaId)?.mediaId;
			if (media) out.push({ mediaId: media, title: node.title });
		} else {
			out.push(...collectCourseLessons(node.children));
		}
	}
	return out;
}

function collectCoursesWithLessons(nodes: CatalogNode[]): CourseOption[] {
	const out: CourseOption[] = [];
	for (const node of nodes) {
		if (node.role === 'course' && node.courseId) {
			const lessons = collectCourseLessons(node.children);
			if (lessons.length > 0) out.push({ courseId: node.courseId, title: node.title, lessons });
		}
	}
	return out;
}

const STAGE_DOT_CLASS: Record<CardStage, string> = {
	new: 'bg-info',
	due: 'bg-warning',
	learning: 'bg-primary/65',
	mastered: 'bg-success'
};

function StageSummaryBar({ counts, className }: { counts: Record<CardStage, number>; className?: string }) {
	const total = counts.new + counts.due + counts.learning + counts.mastered;
	const entries: { key: CardStage; label: string; count: number; barClass: string }[] = [
		{ key: 'new', label: tr('New', 'Novos'), count: counts.new, barClass: 'bg-info' },
		{ key: 'due', label: tr('Due', 'A vencer'), count: counts.due, barClass: 'bg-warning' },
		{ key: 'learning', label: tr('Learning', 'Aprendendo'), count: counts.learning, barClass: 'bg-primary/70' },
		{ key: 'mastered', label: tr('Mastered', 'Dominados'), count: counts.mastered, barClass: 'bg-success' }
	];

	return (
		<div className={cn('space-y-2', className)}>
			<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
				{entries.map((item) => (
					<span key={item.key} className="inline-flex items-center gap-1.5">
						<span aria-hidden="true" className={cn('size-2 rounded-full', STAGE_DOT_CLASS[item.key])} />
						<span>{item.label}</span>
						<span className="font-medium text-foreground">{item.count}</span>
					</span>
				))}
			</div>
			{total > 0 && (
				<div className="flex h-1.5 w-full max-w-md overflow-hidden rounded-full bg-panel" aria-hidden="true">
					{entries.map((item) => (
						item.count > 0 ? (
							<div
								key={item.key}
								className={item.barClass}
								style={{ width: `${(item.count / total) * 100}%` }}
							/>
						) : null
					))}
				</div>
			)}
		</div>
	);
}

/**
 * Shared Anki import studio: drag-and-drop file picker or paste input, `.apkg` guidance,
 * optional multi-cloze expansion, duplicate detection, and live rendered `<CardFace>` preview.
 */
function AnkiImportPanel({
	courses,
	fixedCourse,
	existingCards,
	onImported,
	compact = false,
	embedded = false
}: {
	courses?: CourseOption[];
	fixedCourse?: { title: string; lessons: { mediaId: string; title: string }[] };
	existingCards: Flashcard[];
	onImported?: () => void;
	compact?: boolean;
	embedded?: boolean;
}) {
	const client = useQueryClient();
	const [selectedCourseId, setSelectedCourseId] = useState(courses?.[0]?.courseId ?? '');
	const selectedCourse = courses?.find((c) => c.courseId === selectedCourseId) ?? courses?.[0];
	const activeCourse = fixedCourse ?? selectedCourse;
	const lessons = useMemo(() => activeCourse?.lessons ?? [], [activeCourse]);

	const [selectedMediaId, setSelectedMediaId] = useState('');
	const targetMediaId = selectedMediaId && lessons.some((l) => l.mediaId === selectedMediaId) ? selectedMediaId : (lessons[0]?.mediaId ?? '');

	const [pasteOpen, setPasteOpen] = useState(false);
	const [rawText, setRawText] = useState('');
	const [fileName, setFileName] = useState('');
	const [apkgHint, setApkgHint] = useState(false);
	const [dragging, setDragging] = useState(false);
	const [skipDuplicates, setSkipDuplicates] = useState(true);
	const [splitMultiCloze, setSplitMultiCloze] = useState(true);
	const [statusMessage, setStatusMessage] = useState('');
	const fileInputRef = useRef<HTMLInputElement>(null);

	const parsed = useMemo(() => (rawText.trim() ? parseCardsDetailed(rawText) : null), [rawText]);
	const multiClozeCount = useMemo(() => (parsed ? countMultiClozeNotes(parsed.cards) : 0), [parsed]);
	const preparedCards = useMemo(() => {
		if (!parsed) return [];
		return splitMultiCloze && multiClozeCount > 0 ? expandMultiClozeCards(parsed.cards) : parsed.cards;
	}, [parsed, splitMultiCloze, multiClozeCount]);
	const deduped = useMemo(() => (parsed ? dedupeCards(preparedCards, existingCards) : null), [parsed, preparedCards, existingCards]);
	const duplicateFrontBackKeys = useMemo(() => {
		const seen = new Set(existingCards.map((c) => `${c.front.trim().replace(/\s+/g, ' ')}\0${c.back.trim().replace(/\s+/g, ' ')}`));
		return seen;
	}, [existingCards]);
	const readyCards = useMemo(() => {
		if (!parsed || !deduped) return [];
		return skipDuplicates ? deduped.unique : preparedCards;
	}, [parsed, deduped, skipDuplicates, preparedCards]);
	const batch = useMemo(() => readyCards.slice(0, MAX_IMPORT_CARDS), [readyCards]);
	const overLimit = readyCards.length - batch.length;
	type ImportBatch = { items: typeof batch; mediaId: string; saved: number; overLimit: number };
	const [interrupted, setInterrupted] = useState<ImportBatch | null>(null);
	const retryButton = useRef<HTMLButtonElement>(null);
	const showRetry = interrupted !== null;
	useEffect(() => {
		if (showRetry) retryButton.current?.focus();
	}, [showRetry]);

	const importMutation = useMutation({
		mutationFn: async (attempt: ImportBatch) => {
			const addedCards: Flashcard[] = [];
			for (const item of attempt.items) {
				try {
					addedCards.push(await transport.createFlashcard(attempt.mediaId, item.front, item.back, null));
				} catch {
					break;
				}
			}
			return addedCards;
		},
		onSuccess: (addedCards, attempt) => {
			const saved = attempt.saved + addedCards.length;
			const finished = addedCards.length === attempt.items.length;
			setInterrupted(finished ? null : { ...attempt, saved, items: attempt.items.slice(addedCards.length) });
			if (addedCards.length) {
				const addedIds = new Set(addedCards.map((card) => card.cardId));
				client.setQueryData<Flashcard[]>(CARDS, (list = []) => [...addedCards, ...list.filter((card) => !addedIds.has(card.cardId))]);
				void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			}
			if (!finished) return;
			onImported?.();
			setStatusMessage(tr(
				`${saved} ${saved === 1 ? 'card' : 'cards'} imported.${attempt.overLimit ? ` ${attempt.overLimit} more were left out.` : ''}`,
				`${saved} ${saved === 1 ? 'cartão importado' : 'cartões importados'}.${attempt.overLimit ? ` Outros ${attempt.overLimit} ficaram de fora.` : ''}`
			));
			setRawText('');
			setFileName('');
			setApkgHint(false);
			setPasteOpen(false);
		}
	});

	const loadPickedFile = async (file: File) => {
		setStatusMessage('');
		importMutation.reset();
		const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
		if (isApkgFile(file.name, head)) {
			setApkgHint(true);
			setFileName(file.name);
			setRawText('');
			return;
		}
		const content = await file.text();
		setApkgHint(false);
		setFileName(file.name);
		setRawText(content);
	};

	const onPickFile = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = '';
		if (!file) return;
		await loadPickedFile(file);
	};

	const onDropFile = (event: DragEvent<HTMLFieldSetElement>) => {
		event.preventDefault();
		if (importMutation.isPending) return;
		setDragging(false);
		const file = event.dataTransfer.files?.[0];
		if (file) void loadPickedFile(file);
	};

	const clearInput = () => {
		setRawText('');
		setFileName('');
		setApkgHint(false);
		importMutation.reset();
	};

	if (interrupted) {
		return (
			<div className="space-y-3 rounded-lg border border-[var(--study-rule)] bg-panel/60 p-3.5 text-sm">
				<p role="alert" className="text-destructive">{tr(
					`Import stopped. Saved: ${interrupted.saved}. Still to import: ${interrupted.items.length}.`,
					`A importação parou. Salvos: ${interrupted.saved}. Ainda por importar: ${interrupted.items.length}.`
				)}</p>
				<div className="flex flex-wrap gap-2">
					<Button ref={retryButton} type="button" className="min-h-11" disabled={importMutation.isPending} onClick={() => importMutation.mutate(interrupted)}>
						{importMutation.isPending ? tr('Importing…', 'Importando…') : tr('Retry remaining cards', 'Tentar importar os restantes')}
					</Button>
					<Button type="button" variant="ghost" className="min-h-11" disabled={importMutation.isPending} onClick={() => {
						setInterrupted(null);
						if (interrupted.saved) {
							clearInput();
							onImported?.();
						}
					}}>
						{interrupted.saved ? tr('Discard remaining cards', 'Descartar cartões restantes') : tr('Back to preview', 'Voltar à prévia')}
					</Button>
				</div>
			</div>
		);
	}

	return (
		<fieldset
			disabled={importMutation.isPending}
			onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
			onDragLeave={() => setDragging(false)}
			onDrop={onDropFile}
			className={cn(
				'space-y-4 transition-colors',
				embedded ? 'pt-1' : 'rounded-xl border border-[var(--study-rule)] bg-card p-4',
				compact && !embedded && 'bg-panel/35',
				dragging && (embedded ? 'rounded-lg bg-accent/55 p-2' : 'border-primary bg-accent/55')
			)}
		>
			<div className="flex flex-wrap items-center justify-between gap-3">
				{((courses && courses.length > 0) || lessons.length > 1) ? (
					<div className="flex flex-wrap items-end gap-3">
						{courses && courses.length > 0 && (
							<div className="space-y-1">
								<Label htmlFor={compact ? 'deck-import-course' : 'empty-import-course'} className="text-xs text-muted-foreground">
									{tr('Target course', 'Curso de destino')}
								</Label>
								<select
									id={compact ? 'deck-import-course' : 'empty-import-course'}
									aria-label={tr('Course for imported cards', 'Curso para cartões importados')}
									value={selectedCourse?.courseId ?? ''}
									onChange={(event) => { setSelectedCourseId(event.target.value); setSelectedMediaId(''); }}
									className="block h-11 max-w-[15rem] truncate rounded-[var(--radius)] border border-input bg-background px-2.5 text-xs"
								>
									{courses.map((course) => <option key={course.courseId} value={course.courseId}>{course.title}</option>)}
								</select>
							</div>
						)}
						{lessons.length > 1 && (
							<div className="space-y-1">
								<Label htmlFor={compact ? 'deck-import-lesson' : 'empty-import-lesson'} className="text-xs text-muted-foreground">
									{tr('Target lesson', 'Aula de destino')}
								</Label>
								<select
									id={compact ? 'deck-import-lesson' : 'empty-import-lesson'}
									aria-label={tr('Lesson for imported cards', 'Aula para cartões importados')}
									value={targetMediaId}
									onChange={(event) => setSelectedMediaId(event.target.value)}
									className="block h-11 max-w-[15rem] truncate rounded-[var(--radius)] border border-input bg-background px-2.5 text-xs"
								>
									{lessons.map((lesson) => <option key={lesson.mediaId} value={lesson.mediaId}>{lesson.title}</option>)}
								</select>
							</div>
						)}
					</div>
				) : (!pasteOpen && !parsed && !apkgHint ? (
					<p className="min-w-0 flex-1 text-xs text-muted-foreground">
						{tr(
							'Drop or import Anki (.txt, .tsv), CSV/semicolon, Front :: Back, or Cloze ({{c1::…}}).',
							'Solte ou importe Anki (.txt, .tsv), CSV/ponto e vírgula, Frente :: Verso ou Cloze ({{c1::…}}).'
						)}
					</p>
				) : <span />)}
				<div className="flex flex-wrap items-center gap-2">
					<input
						ref={fileInputRef}
						type="file"
						accept=".txt,.tsv,.csv,.apkg,.colpkg,text/plain,text/csv,text/tab-separated-values"
						className="sr-only"
						tabIndex={-1}
						aria-label={tr('Card file to import', 'Arquivo de cartões para importar')}
						onChange={(event) => { void onPickFile(event); }}
					/>
					<Button type="button" variant="outline" disabled={importMutation.isPending || !targetMediaId} onClick={() => fileInputRef.current?.click()}>
						<Upload className="size-4" aria-hidden="true" />
						{tr('Import cards', 'Importar cartões')}
					</Button>
					<Button type="button" variant={pasteOpen ? 'secondary' : 'outline'} aria-expanded={pasteOpen} onClick={() => setPasteOpen((v) => !v)}>
						{tr('Paste from Anki', 'Colar do Anki')}
					</Button>
				</div>
			</div>

			{!pasteOpen && !parsed && !apkgHint && ((courses && courses.length > 0) || lessons.length > 1) && (
				<p className="text-xs text-muted-foreground">
					{tr(
						'Drop or import Anki (.txt, .tsv), CSV/semicolon, Front :: Back, or Cloze ({{c1::…}}).',
						'Solte ou importe Anki (.txt, .tsv), CSV/ponto e vírgula, Frente :: Verso ou Cloze ({{c1::…}}).'
					)}
				</p>
			)}

			{apkgHint && (
				<div role="alert" className="space-y-2 rounded-lg border border-reward/45 bg-reward-tint/45 p-3 text-sm">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<p className="font-medium text-foreground">
							{tr(`“${fileName}” is a compressed Anki package (.apkg).`, `“${fileName}” é um pacote Anki compactado (.apkg).`)}
						</p>
						<Button type="button" variant="ghost" size="xs" onClick={clearInput}>{tr('Dismiss', 'Dispensar')}</Button>
					</div>
					<p className="text-xs text-muted-foreground">
						{tr(
							'To keep your deck offline-safe with Cloze, formatting, and tags intact: open Anki Desktop → File → Export → choose “Notes in Plain Text (.txt)” and drop that file here.',
							'Para manter seu baralho offline com Cloze, formatação e tags intactos: abra o Anki Desktop → Arquivo → Exportar → escolha “Notas em Texto Simples (.txt)” e solte o arquivo aqui.'
						)}
					</p>
				</div>
			)}

			{pasteOpen && (
				<div className="space-y-1.5">
					<Label htmlFor={compact ? 'deck-paste-anki' : 'empty-paste-anki'}>{tr('Paste Anki export or delimited lines', 'Cole exportação do Anki ou linhas delimitadas')}</Label>
					<textarea
						id={compact ? 'deck-paste-anki' : 'empty-paste-anki'}
						rows={4}
						value={rawText}
						onChange={(event) => { setFileName(''); setApkgHint(false); setRawText(event.target.value); setStatusMessage(''); importMutation.reset(); }}
						placeholder={tr('Front<tab>Back, Front :: Back, Front;Back, or {{c1::Cloze}}', 'Frente<tab>Verso, Frente :: Verso, Frente;Verso ou {{c1::Cloze}}')}
						className="w-full rounded-lg border border-input bg-background p-2.5 font-mono text-xs leading-relaxed"
					/>
				</div>
			)}

			{parsed && (
				<div className="space-y-3 rounded-lg border border-[var(--study-rule)] bg-panel/60 p-3.5 text-sm">
					<div className="flex flex-wrap items-center gap-2 text-xs">
						{fileName && <span className="font-medium text-foreground">{fileName}</span>}
						<span className="inline-flex items-center rounded-full border border-[var(--study-rule)] bg-card px-2 py-0.5 font-medium text-foreground">{formatLabel(parsed.format)}</span>
						{parsed.deckName && <span className="text-muted-foreground">{tr(`Deck: ${parsed.deckName}`, `Baralho: ${parsed.deckName}`)}</span>}
					</div>
					{preparedCards.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							{tr('No cards found. Use one card per line: front, a tab (or comma/semicolon/::), then back, or Anki Cloze {{c1::…}}.', 'Nenhum cartão encontrado. Use um cartão por linha: frente, tabulação (ou vírgula/ponto e vírgula/::) e verso, ou Cloze {{c1::…}}.')}
						</p>
					) : (
						<>
							<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
								<span className="font-medium text-foreground tabular-nums">
									{tr(`${batch.length} ${batch.length === 1 ? 'new card' : 'new cards'} ready`, `${batch.length} ${batch.length === 1 ? 'novo cartão pronto' : 'novos cartões prontos'}`)}
								</span>
								{deduped && deduped.duplicateCount > 0 && (
									<span className="text-muted-foreground tabular-nums">
										{skipDuplicates
											? tr(`${deduped.duplicateCount} ${deduped.duplicateCount === 1 ? 'duplicate' : 'duplicates'} skipped`, `${deduped.duplicateCount} ${deduped.duplicateCount === 1 ? 'duplicado ignorado' : 'duplicados ignorados'}`)
											: tr(`${deduped.duplicateCount} ${deduped.duplicateCount === 1 ? 'duplicate' : 'duplicates'} included`, `${deduped.duplicateCount} ${deduped.duplicateCount === 1 ? 'duplicado incluído' : 'duplicados incluídos'}`)}
									</span>
								)}
								{parsed.skippedInvalid > 0 && (
									<span className="text-muted-foreground tabular-nums">
										{tr(`${parsed.skippedInvalid} invalid ignored`, `${parsed.skippedInvalid} inválidos ignorados`)}
									</span>
								)}
							</div>

							<ul aria-label={tr('Import preview', 'Prévia da importação')} className="max-h-56 divide-y divide-[var(--study-rule)] overflow-y-auto rounded-lg border border-[var(--study-rule)] bg-card">
								{preparedCards.slice(0, 20).map((item, idx) => {
									const normKey = `${item.front.trim().replace(/\s+/g, ' ')}\0${item.back.trim().replace(/\s+/g, ' ')}`;
									const isDup = duplicateFrontBackKeys.has(normKey);
									return (
										<li key={idx} className={cn('grid gap-2 px-3 py-2.5 text-xs sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-start', isDup && skipDuplicates && 'opacity-50')}>
											<CardFace text={item.front} revealed className="font-medium text-foreground" />
											<CardFace text={item.back} revealed className="text-muted-foreground" />
											<div className="flex flex-wrap items-center gap-1 sm:justify-end">
												{item.cloze && (
													<span className="rounded bg-warning-tint px-1.5 py-0.5 text-[11px] font-medium text-warning">
														{tr('Cloze', 'Cloze')}
													</span>
												)}
												{isDup && (
													<span className="rounded bg-panel px-1.5 py-0.5 text-[11px] text-muted-foreground">
														{tr('Duplicate', 'Duplicado')}
													</span>
												)}
											</div>
										</li>
									);
								})}
							</ul>
							{preparedCards.length > 20 && (
								<p className="text-xs text-muted-foreground tabular-nums">
									{tr(`Showing first 20 of ${preparedCards.length} parsed cards.`, `Mostrando os 20 primeiros de ${preparedCards.length} cartões lidos.`)}
								</p>
							)}
							{overLimit > 0 && (
								<p className="text-xs text-muted-foreground">
									{tr(`Up to ${MAX_IMPORT_CARDS} cards can be imported per batch (${overLimit} will be skipped).`, `Até ${MAX_IMPORT_CARDS} cartões podem ser importados por vez (${overLimit} ficarão de fora).`)}
								</p>
							)}

							<div className="flex flex-wrap items-center justify-between gap-3 pt-1">
								<div className="flex flex-wrap items-center gap-x-4 gap-y-1">
									<label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
										<input type="checkbox" checked={skipDuplicates} onChange={(event) => setSkipDuplicates(event.target.checked)} className="size-4 accent-primary" />
										{tr('Skip duplicates', 'Ignorar duplicados')}
									</label>
									{multiClozeCount > 0 && (
										<label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
											<input type="checkbox" checked={splitMultiCloze} onChange={(event) => setSplitMultiCloze(event.target.checked)} className="size-4 accent-primary" />
											{tr('Split multi-cloze notes', 'Separar notas multi-cloze')}
										</label>
									)}
								</div>
								<div className="flex items-center gap-2">
									<Button type="button" variant="ghost" size="sm" onClick={clearInput}>{tr('Cancel', 'Cancelar')}</Button>
									<Button type="button" size="sm" disabled={batch.length === 0 || importMutation.isPending || !targetMediaId} onClick={() => {
										setStatusMessage('');
										importMutation.mutate({ items: batch, mediaId: targetMediaId, saved: 0, overLimit });
									}}>
										{importMutation.isPending
											? tr('Importing…', 'Importando…')
											: tr(`Import ${batch.length} ${batch.length === 1 ? 'card' : 'cards'}`, `Importar ${batch.length} ${batch.length === 1 ? 'cartão' : 'cartões'}`)}
									</Button>
								</div>
							</div>
						</>
					)}
				</div>
			)}

			{statusMessage && <p role="status" className="text-sm text-muted-foreground">{statusMessage}</p>}
		</fieldset>
	);
}

/**
 * Review: every card you made in your lessons, due when you are about to forget it. Pick a course
 * (one deck per course), then study its due cards one at a time. Cards are made in a lesson or
 * imported cleanly from Anki; this workspace handles study, browsing, editing, and exchange.
 */
export function ReviewPage() {
	useLocale();
	const catalog = useCatalog();
	const [params] = useSearchParams();
	const courseId = params.get('course');
	const cards = useQuery({ queryKey: CARDS, enabled: studySyncSupported, queryFn: () => transport.listFlashcards() });
	const dueCount = useQuery({ queryKey: ['flashcards', 'due'], enabled: studySyncSupported, queryFn: () => transport.dueFlashcardCount() });
	const [rawNow, setNow] = useState(nowSeconds);
	const [emptyImportOpen, setEmptyImportOpen] = useState(false);
	const [hubImportOpen, setHubImportOpen] = useState(false);

	const all = useMemo(() => cards.data ?? [], [cards.data]);
	const now = useMemo(() => Math.max(rawNow, ...all.map((c) => c.createdAt)), [rawNow, all]);
	const syncNow = () => {
		setNow(nowSeconds());
	};

	useEffect(() => {
		const timer = setInterval(() => setNow(nowSeconds()), 15_000);
		return () => clearInterval(timer);
	}, []);

	const courseOf = (card: Flashcard) => findLessonLocation(catalog.data ?? null, card.mediaId)?.courseId ?? GONE;
	const decks = useMemo(() => {
		const map = new Map<string, { due: number; total: number }>();
		for (const card of all) {
			const id = findLessonLocation(catalog.data ?? null, card.mediaId)?.courseId ?? GONE;
			const deck = map.get(id) ?? { due: 0, total: 0 };
			deck.total += 1;
			if (card.nextDue <= now) deck.due += 1;
			map.set(id, deck);
		}
		return map;
	}, [all, catalog.data, now]);

	const coursesWithLessons = useMemo(() => collectCoursesWithLessons(catalog.data?.nodes ?? []), [catalog.data]);
	const overviewStages = useMemo(() => summarizeStages(all, now), [all, now]);

	const enrichedAll = useMemo(() => all.map((card) => {
		const loc = findLessonLocation(catalog.data ?? null, card.mediaId);
		return {
			front: card.front,
			back: card.back,
			tags: loc ? [loc.courseTitle, loc.lesson.title] : undefined,
			deckName: loc?.courseTitle ?? tr('Library', 'Biblioteca'),
			lessonTitle: loc?.lesson.title
		};
	}), [all, catalog.data]);

	// Export files live only while the links are shown.
	const exportTsvUrl = useBlobUrl(all.length > 0 ? cardsToTsv(enrichedAll, { includeTags: true }) : null, 'text/tab-separated-values');
	const exportMdUrl = useBlobUrl(all.length > 0 ? cardsToMarkdown(enrichedAll, tr('LearnVault flashcards', 'Cartões do LearnVault')) : null, 'text/markdown');

	if (!studySyncSupported) return <PageHeader icon={Layers} title={tr('Review', 'Revisão')} description={tr('Study tracking is off on this server.', 'O acompanhamento de estudo está desligado neste servidor.')} />;
	if (cards.isPending || catalog.isPending) return <p role="status" className="text-muted-foreground">{tr('Loading cards…', 'Carregando cartões…')}</p>;
	if ((cards.isError && !cards.data) || (catalog.isError && !catalog.data)) {
		const failed = cards.isError && !cards.data ? cards : catalog;
		return <QueryFailure message={tr('Could not load your review cards.', 'Não foi possível carregar seus cartões de revisão.')} retry={() => void failed.refetch()} />;
	}
	if (courseId === ALL) return <Deck courseId={ALL} title={tr('All courses', 'Todos os cursos')} cards={all} now={now} onSyncNow={syncNow} />;
	if (courseId) {
		const title = courseId === GONE ? tr('Lessons no longer in the library', 'Aulas que não estão mais na biblioteca') : (catalog.data?.nodes ?? []).find((node) => node.courseId === courseId)?.title ?? courseId;
		return <Deck courseId={courseId} title={title} cards={all.filter((card) => courseOf(card) === courseId)} now={now} onSyncNow={syncNow} />;
	}
	if (all.length === 0 || emptyImportOpen) {
		const firstCourse = catalog.data?.nodes.find((node) => node.role === 'course');
		return (
			<div className="space-y-8">
				<PageHeader icon={Layers} title={tr('Cards to review', 'Cartões para revisar')} description={tr('Revisit what you learned in your lessons.', 'Relembre o que você estudou nas aulas.')} />
				<div className="study-empty space-y-4">
					{all.length === 0 && (
						<>
							<h2 className="text-lg font-semibold tracking-tight">{tr('No cards yet', 'Nenhum cartão ainda')}</h2>
							<p className="text-sm text-muted-foreground">{tr('Open a lesson and use its Cards tab to create flashcards. They will appear here when it is time to review.', 'Abra uma aula e use a aba Cartões para criar cartões. Eles aparecerão aqui quando vencerem.')}</p>
							<div className="flex flex-wrap items-center justify-start gap-2 pt-2">
								{firstCourse?.courseId && <Link to={`/course/${encodeURIComponent(firstCourse.courseId)}`} className={buttonVariants({ variant: 'default' })}>{tr(`Open ${firstCourse.title}`, `Abrir ${firstCourse.title}`)}</Link>}
								<Link to="/" className={buttonVariants({ variant: firstCourse?.courseId ? 'outline' : 'default' })}>{tr('Browse your library', 'Explorar a biblioteca')}</Link>
							</div>
						</>
					)}
					{coursesWithLessons.length > 0 && (
						<div className="border-t border-[var(--study-rule)] pt-4 text-left">
							<button
								type="button"
								aria-expanded={emptyImportOpen}
								onClick={() => setEmptyImportOpen((open) => !open)}
								className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-foreground underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
							>
								<ChevronDown className={cn('size-4 transition-transform', emptyImportOpen && 'rotate-180')} aria-hidden="true" />
								{tr('Import from Anki (.txt / .tsv / .csv)', 'Importar do Anki (.txt / .tsv / .csv)')}
							</button>
							{emptyImportOpen && (
								<div className="mt-3">
									<AnkiImportPanel courses={coursesWithLessons} existingCards={all} onImported={() => { syncNow(); setEmptyImportOpen(false); }} embedded />
								</div>
							)}
						</div>
					)}
				</div>
			</div>
		);
	}
	// The server count matches the queue; the deck sum is the offline/failed fallback.
	const due = dueCount.data ?? [...decks.values()].reduce((sum, deck) => sum + deck.due, 0);
	return (
		<div className="space-y-8">
			<div className="space-y-3">
				<PageHeader
					title={tr('Review', 'Revisão')}
					description={due === 0 ? tr('Nothing is due right now. Cards come back when they are due.', 'Nada vence agora. Os cartões voltam quando vencerem.') : formatCount(due, tr('card is due', 'cartão vence agora'), tr('cards are due', 'cartões vencem agora'))}
					actions={(
						<div className="flex flex-wrap items-center gap-2">
							{coursesWithLessons.length > 0 && (
								<Button type="button" variant={hubImportOpen ? 'secondary' : 'outline'} size="lg" aria-expanded={hubImportOpen} onClick={() => setHubImportOpen((open) => !open)}>
									<Upload className="size-4" aria-hidden="true" />
									{tr('Import from Anki', 'Importar do Anki')}
								</Button>
							)}
							{due > 0 && <Link to={`/review?course=${ALL}&start=1`} className={cn(buttonVariants({ size: 'lg' }), 'px-8')}>{tr('Start review', 'Começar revisão')}</Link>}
						</div>
					)}
				/>
				<StageSummaryBar counts={overviewStages} />
			</div>
			{hubImportOpen && coursesWithLessons.length > 0 && (
				<AnkiImportPanel
					courses={coursesWithLessons}
					existingCards={all}
					onImported={() => { syncNow(); setHubImportOpen(false); }}
				/>
			)}
			<CoursePicker stats={decks} to={(id) => `/review?course=${encodeURIComponent(id)}`} />
			{(exportTsvUrl || exportMdUrl) && (
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--study-rule)] pt-4 text-sm text-muted-foreground">
					<p className="mr-auto">{tr('Create cards in a lesson’s Cards tab, inside any deck, or import an Anki export above.', 'Crie cartões na aba Cartões de uma aula, dentro de qualquer baralho, ou importe um arquivo do Anki acima.')}</p>
					{exportTsvUrl && (
						<a href={exportTsvUrl} download="learnvault-cards.tsv" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
							<Download className="size-4" aria-hidden="true" />{tr('Export for Anki', 'Exportar para o Anki')}
						</a>
					)}
					{exportMdUrl && (
						<a href={exportMdUrl} download="learnvault-cards.md" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
							<Download className="size-4" aria-hidden="true" />{tr('Export Markdown', 'Exportar Markdown')}
						</a>
					)}
				</div>
			)}
		</div>
	);
}

/** One deck: due SRS review, cram/practice mode, and card browser/editor. */
function Deck({ courseId, title, cards, now, onSyncNow }: { courseId: string; title: string; cards: Flashcard[]; now: number; onSyncNow?: () => void }) {
	const client = useQueryClient();
	const catalog = useCatalog();
	const due = useMemo(() => cards.filter((card) => card.nextDue <= now), [cards, now]);
	// The session works through the queued cards when it started, so its count stays put.
	const [params] = useSearchParams();
	const [queue, setQueue] = useState<string[] | null>(() => (params.get('start') && due.length > 0 ? due.map((card) => card.cardId) : null));
	const [tally, setTally] = useState<Partial<Record<ReviewRating, number>>>({});
	const [missedIds, setMissedIds] = useState<string[]>([]);
	const [practice, setPractice] = useState(false);
	const [reverse, setReverse] = useState(false);
	const [done, setDone] = useState(0);
	const [revealed, setRevealed] = useState(false);
	const [showShortcuts, setShowShortcuts] = useState(false);
	const [sessionEditing, setSessionEditing] = useState<{ cardId: string; front: string; back: string } | null>(null);
	const [filter, setFilter] = useState<'all' | 'due' | 'scheduled' | 'new' | 'mastered'>('all');
	const [query, setQuery] = useState('');
	const [creating, setCreating] = useState<{ mediaId: string; front: string; back: string } | null>(null);
	const [createPreviewRevealed, setCreatePreviewRevealed] = useState(false);
	const [editing, setEditing] = useState<{ cardId: string; front: string; back: string } | null>(null);
	const [deleting, setDeleting] = useState<Flashcard | null>(null);
	const sessionFrontRef = useRef<HTMLTextAreaElement>(null);
	const createFrontRef = useRef<HTMLTextAreaElement>(null);
	const browseFrontRef = useRef<HTMLTextAreaElement>(null);
	const courseLessons = useMemo(() => {
		if (courseId === ALL || courseId === GONE) return [];
		const course = findCourse(catalog.data ?? null, courseId);
		return course ? collectCourseLessons(course.children) : [];
	}, [catalog.data, courseId]);

	const stageCounts = useMemo(() => summarizeStages(cards, now), [cards, now]);
	const allClozeOnly = cards.length > 0 && cards.every((card) => hasCloze(card.front));
	const slug = useMemo(() => slugify(courseId === ALL ? 'all-courses' : title), [courseId, title]);

	const enrichedCards = useMemo(() => cards.map((card) => {
		const loc = findLessonLocation(catalog.data ?? null, card.mediaId);
		return {
			front: card.front,
			back: card.back,
			tags: loc ? (courseId === ALL ? [loc.courseTitle, loc.lesson.title] : [loc.lesson.title]) : undefined,
			deckName: courseId === ALL ? (loc?.courseTitle ?? title) : title,
			lessonTitle: loc?.lesson.title
		};
	}), [cards, catalog.data, courseId, title]);
	const clozeCards = useMemo(() => enrichedCards.filter((card) => hasCloze(card.front)), [enrichedCards]);

	const deckAnkiUrl = useBlobUrl(cards.length > 0 ? cardsToTsv(enrichedCards, { deckName: title, includeTags: true }) : null, 'text/tab-separated-values');
	const deckClozeUrl = useBlobUrl(clozeCards.length > 0 ? cardsToClozeTsv(clozeCards, { deckName: title, includeTags: true }) : null, 'text/tab-separated-values');
	const deckMdUrl = useBlobUrl(cards.length > 0 ? cardsToMarkdown(enrichedCards, title) : null, 'text/markdown');

	const retryRef = useRef<HTMLButtonElement>(null);
	const review = useMutation({
		mutationFn: ({ cardId, rating }: { cardId: string; rating: ReviewRating }) => transport.reviewFlashcard(cardId, rating),
		onSuccess: (card, { rating }) => {
			setTally((value) => ({ ...value, [rating]: (value[rating] ?? 0) + 1 }));
			if (rating === 'again') {
				setMissedIds((ids) => (ids.includes(card.cardId) ? ids : [...ids, card.cardId]));
			}
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === card.cardId ? card : item)));
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			void client.invalidateQueries({ queryKey: ['flashcard-reviews', card.cardId] });
			setRevealed(false);
			setSessionEditing(null);
			setDone((value) => value + 1);
		},
		onError: () => {
			requestAnimationFrame(() => retryRef.current?.focus());
		}
	});
	const createCard = useMutation({
		mutationFn: ({ mediaId, front, back }: { mediaId: string; front: string; back: string }) => transport.createFlashcard(mediaId, front, back, null),
		onSuccess: (created) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => [created, ...list]);
			client.setQueryData<number>(['flashcards', 'due'], (prev) => (prev ?? 0) + 1);
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			onSyncNow?.();
			setCreating(null);
			setCreatePreviewRevealed(false);
		}
	});
	const saveEdit = useMutation({
		mutationFn: ({ cardId, front, back }: { cardId: string; front: string; back: string }) => transport.updateFlashcard(cardId, front, back),
		onSuccess: (updated) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === updated.cardId ? updated : item)));
			setEditing(null);
			setSessionEditing(null);
		}
	});
	const remove = useMutation({
		mutationFn: (cardId: string) => transport.deleteFlashcard(cardId),
		onSuccess: (_, cardId) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.filter((item) => item.cardId !== cardId));
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			setDeleting(null);
		}
	});

	// A card deleted elsewhere while the session runs is skipped instead of ending the session early.
	const live = useMemo(() => (queue ?? []).filter((id) => cards.some((card) => card.cardId === id)), [queue, cards]);
	const current = queue && done < live.length ? cards.find((card) => card.cardId === live[done]) ?? null : null;
	const wrapper = useRef<HTMLDivElement>(null);
	// The button that was focused disappears when the answer shows, so focus moves to the session itself and 1-4 keep working.
	useEffect(() => { if (revealed) wrapper.current?.focus(); }, [revealed]);
	const location = current ? findLessonLocation(catalog.data ?? null, current.mediaId) : null;
	const leave = () => {
		review.reset();
		setQueue(null);
		setPractice(false);
		setDone(0);
		setRevealed(false);
		setTally({});
		setMissedIds([]);
		setSessionEditing(null);
	};
	const startSession = (list: Flashcard[], isPractice: boolean) => {
		onSyncNow?.();
		review.reset();
		setPractice(isPractice);
		setQueue(list.map((card) => card.cardId));
		setDone(0);
		setRevealed(false);
		setTally({});
		setMissedIds([]);
		setSessionEditing(null);
	};
	const rate = (rating: ReviewRating) => {
		if (!current || review.isPending || sessionEditing) return;
		if (practice) {
			if (rating === 'again') setQueue((q) => (q ? [...q, current.cardId] : q));
			setRevealed(false);
			setDone((value) => value + 1);
			return;
		}
		review.mutate({ cardId: current.cardId, rating });
	};
	const applyClozeToField = (
		ref: { current: HTMLTextAreaElement | null },
		value: string,
		onChange: (nextValue: string) => void
	) => {
		const el = ref.current;
		const start = el ? el.selectionStart : value.length;
		const end = el ? el.selectionEnd : value.length;
		const next = insertCloze(value, start, end);
		onChange(next.value);
		requestAnimationFrame(() => {
			ref.current?.focus();
			ref.current?.setSelectionRange(next.start, next.end);
		});
	};
	const onKeyDown = (event: KeyboardEvent) => {
		const targetEl = event.target as HTMLElement | null;
		const inField = Boolean(targetEl?.closest('input, textarea, select'));
		if (sessionEditing) {
			if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'c') {
				event.preventDefault();
				applyClozeToField(sessionFrontRef, sessionEditing.front, (nextFront) => setSessionEditing({ ...sessionEditing, front: nextFront }));
				return;
			}
			if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
				event.preventDefault();
				if (sessionEditing.front.trim() && sessionEditing.back.trim() && !saveEdit.isPending) {
					saveEdit.mutate({ cardId: sessionEditing.cardId, front: sessionEditing.front.trim(), back: sessionEditing.back.trim() });
				}
				return;
			}
			if (event.key === 'Escape') {
				event.preventDefault();
				setSessionEditing(null);
			}
			return;
		}
		if (inField) return;
		if (event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey) {
			event.preventDefault();
			setShowShortcuts((value) => !value);
			return;
		}
		if (!current || review.isPending) return;
		if ((event.key === 'e' || event.key === 'E') && !event.ctrlKey && !event.metaKey && !event.altKey) {
			event.preventDefault();
			setSessionEditing({ cardId: current.cardId, front: current.front, back: current.back });
			return;
		}
		if (!revealed && !targetEl?.closest('button, a') && (event.key === ' ' || event.key === 'Enter')) {
			event.preventDefault();
			setRevealed(true);
		}
		else if (revealed && event.key === '1') { event.preventDefault(); rate('again'); }
		else if (revealed && event.key === '2') { event.preventDefault(); rate('hard'); }
		else if (revealed && event.key === '3') { event.preventDefault(); rate('good'); }
		else if (revealed && event.key === '4') { event.preventDefault(); rate('easy'); }
	};

	const needle = normalizeForSearch(query);
	const visibleCards = useMemo(() => cards.filter((card) => {
		if (filter === 'due' && card.nextDue > now) return false;
		if (filter === 'scheduled' && card.nextDue <= now) return false;
		if (filter === 'new' && cardStage(card, now) !== 'new') return false;
		if (filter === 'mastered' && cardStage(card, now) !== 'mastered') return false;
		if (needle && !normalizeForSearch(`${card.front} ${card.back}`).includes(needle)) return false;
		return true;
	}), [cards, filter, needle, now]);

	const resolvedCreateBack = creating
		? (creating.back.trim() || (hasCloze(creating.front) ? extractClozeAnswers(creating.front).map((item) => item.answer).join(' · ').trim() : ''))
		: '';

	const submitCreate = (event: FormEvent) => {
		event.preventDefault();
		if (creating && creating.mediaId && creating.front.trim() && resolvedCreateBack && !createCard.isPending) {
			createCard.mutate({ mediaId: creating.mediaId, front: creating.front.trim(), back: resolvedCreateBack });
		}
	};

	const submitEdit = (event: FormEvent) => {
		event.preventDefault();
		if (editing && editing.front.trim() && editing.back.trim() && !saveEdit.isPending) {
			saveEdit.mutate({ cardId: editing.cardId, front: editing.front.trim(), back: editing.back.trim() });
		}
	};

	const submitSessionEdit = (event: FormEvent) => {
		event.preventDefault();
		if (sessionEditing && sessionEditing.front.trim() && sessionEditing.back.trim() && !saveEdit.isPending) {
			saveEdit.mutate({ cardId: sessionEditing.cardId, front: sessionEditing.front.trim(), back: sessionEditing.back.trim() });
		}
	};

	if (queue) {
		const total = live.length;
		const missedCards = missedIds.map((id) => cards.find((card) => card.cardId === id)).filter((card): card is Flashcard => Boolean(card));
		const isCloze = current ? hasCloze(current.front) : false;
		const currentStage = current ? cardStage(current, now) : 'new';
		const effectiveReverse = reverse && !isCloze;
		const displayedFront = current ? (effectiveReverse ? current.back : current.front) : '';
		const displayedBack = current ? (effectiveReverse ? current.front : current.back) : '';

		return (
			// eslint-disable-next-line jsx-a11y/no-static-element-interactions -- keyboard shortcuts for the review controls inside
			<div ref={wrapper} tabIndex={-1} className="mx-auto max-w-2xl space-y-4 outline-none sm:space-y-5" onKeyDown={onKeyDown}>
				<div className="flex items-center gap-2 sm:gap-3">
					<Button variant="ghost" size="icon" className="size-11 shrink-0" onClick={leave} aria-label={tr('Close', 'Fechar')}><ArrowLeft /></Button>
					<div className="min-w-0 flex-1">
						<p className="truncate text-sm font-medium">{title}{practice && <span className="font-normal text-muted-foreground"> · {tr('Practice, schedule unchanged', 'Prática, agenda mantida')}</span>}</p>
						<div role="progressbar" aria-label={tr(`${done} of ${total} cards reviewed`, `${done} de ${total} cartões revisados`)} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-border-strong/45">
							<div className="h-full rounded-full bg-primary transition-[width] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
						</div>
					</div>
					<p className="shrink-0 text-sm tabular-nums text-muted-foreground">{current ? tr(`${done + 1} of ${total}`, `${done + 1} de ${total}`) : tr(`${total} of ${total}`, `${total} de ${total}`)}</p>
					{current && (
						<Button
							type="button"
							variant="ghost"
							size="icon"
							className="size-11 shrink-0"
							aria-label={tr('Edit card', 'Editar cartão')}
							aria-expanded={Boolean(sessionEditing)}
							title={tr('Edit card (E)', 'Editar cartão (E)')}
							onClick={() => setSessionEditing((prev) => (prev ? null : { cardId: current.cardId, front: current.front, back: current.back }))}
						>
							<Pencil className="size-4" aria-hidden="true" />
						</Button>
					)}
					<Button
						type="button"
						variant={showShortcuts ? 'secondary' : 'ghost'}
						size="icon"
						className="size-11 shrink-0"
						aria-label={tr('Keyboard shortcuts', 'Atalhos de teclado')}
						aria-expanded={showShortcuts}
						title={tr('Keyboard shortcuts (?)', 'Atalhos de teclado (?)')}
						onClick={() => setShowShortcuts((value) => !value)}
					>
						<CircleHelp className="size-4" aria-hidden="true" />
					</Button>
				</div>
				{showShortcuts && (
					<div role="region" aria-label={tr('Keyboard shortcuts', 'Atalhos de teclado')} className="rounded-lg border border-[var(--study-rule)] bg-panel/70 px-4 py-3 text-xs text-muted-foreground">
						<ul className="flex flex-wrap gap-x-5 gap-y-2">
							<li className="inline-flex items-center gap-1.5"><kbd className="rounded border border-[var(--study-rule)] bg-card px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">Space</kbd> {tr('Show answer', 'Mostrar resposta')}</li>
							<li className="inline-flex items-center gap-1.5"><kbd className="rounded border border-[var(--study-rule)] bg-card px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">1–4</kbd> {tr('Rate Again / Hard / Good / Easy', 'Avaliar De novo / Difícil / Bom / Fácil')}</li>
							<li className="inline-flex items-center gap-1.5"><kbd className="rounded border border-[var(--study-rule)] bg-card px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">E</kbd> {tr('Edit card', 'Editar cartão')}</li>
							<li className="inline-flex items-center gap-1.5"><kbd className="rounded border border-[var(--study-rule)] bg-card px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">?</kbd> {tr('Toggle shortcuts', 'Mostrar/ocultar atalhos')}</li>
						</ul>
					</div>
				)}
				{current ? (
					<>
						<div className="study-surface flex min-h-[15rem] flex-col p-5 sm:p-8" aria-live="polite">
							<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
								<span className="inline-flex items-center gap-1.5">
									<span aria-hidden="true" className={cn('size-2 rounded-full', STAGE_DOT_CLASS[currentStage])} />
									<span>{stageLabel(currentStage)}</span>
									{current.intervalDays > 0 && <span className="tabular-nums">· {tr(`${current.intervalDays}d interval`, `intervalo de ${current.intervalDays}d`)}</span>}
								</span>
								{location && <p className="min-w-0 truncate">{courseId === ALL && `${location.courseTitle} · `}{location.lesson.title}{current.positionSeconds == null ? '' : ` · ${formatDuration(current.positionSeconds)}`}</p>}
								<div className="flex items-center gap-1.5">
									{isCloze && <span className="rounded bg-warning-tint px-1.5 py-0.5 text-[11px] font-medium text-warning">{tr('Cloze', 'Cloze')}</span>}
									{effectiveReverse && <span className="rounded bg-panel px-1.5 py-0.5 text-[11px] font-medium text-foreground">{tr('Reversed', 'Invertido')}</span>}
								</div>
							</div>
							{sessionEditing && sessionEditing.cardId === current.cardId ? (
								<form onSubmit={submitSessionEdit} className="my-auto space-y-3 pt-4" aria-label={tr('Edit card', 'Editar cartão')}>
									<div className="space-y-1.5">
										<div className="flex flex-wrap items-center justify-between gap-2">
											<Label htmlFor="session-edit-front">{tr('Front', 'Frente')}</Label>
											<Button
												type="button"
												variant="outline"
												size="xs"
												onClick={() => applyClozeToField(sessionFrontRef, sessionEditing.front, (nextFront) => setSessionEditing({ ...sessionEditing, front: nextFront }))}
												aria-keyshortcuts="Control+Shift+C"
												title={tr('Wrap selected text as Cloze (Ctrl+Shift+C)', 'Transformar seleção em Cloze (Ctrl+Shift+C)')}
											>
												{tr('Cloze', 'Cloze')} <span className="font-mono text-xs opacity-75">{'{{c1::…}}'}</span>
											</Button>
										</div>
										{/* eslint-disable-next-line jsx-a11y/no-autofocus -- quick edit requested by the learner */}
										<textarea ref={sessionFrontRef} id="session-edit-front" autoFocus rows={2} maxLength={4000} required value={sessionEditing.front} onChange={(event) => setSessionEditing({ ...sessionEditing, front: event.target.value })} className="w-full rounded-lg border border-input bg-background p-2.5 text-sm leading-relaxed" />
									</div>
									<div className="space-y-1.5">
										<Label htmlFor="session-edit-back">{tr('Back', 'Verso')}</Label>
										<textarea id="session-edit-back" rows={3} maxLength={4000} required value={sessionEditing.back} onChange={(event) => setSessionEditing({ ...sessionEditing, back: event.target.value })} className="w-full rounded-lg border border-input bg-background p-2.5 text-sm leading-relaxed" />
									</div>
									{saveEdit.error && <p role="alert" className="text-sm text-destructive">{saveEdit.error.message}</p>}
									<div className="flex items-center justify-between gap-2">
										<span className="hidden text-xs text-muted-foreground sm:inline">{tr('Ctrl+Enter saves · Esc cancels', 'Ctrl+Enter salva · Esc cancela')}</span>
										<div className="ml-auto flex gap-2">
											<Button type="button" variant="outline" size="sm" onClick={() => setSessionEditing(null)}>{tr('Cancel', 'Cancelar')}</Button>
											<Button type="submit" size="sm" disabled={saveEdit.isPending || !sessionEditing.front.trim() || !sessionEditing.back.trim()}>{saveEdit.isPending ? tr('Saving…', 'Salvando…') : tr('Save card', 'Salvar cartão')}</Button>
										</div>
									</div>
								</form>
							) : (
								<div className="my-auto space-y-5 py-4 text-center sm:py-5">
									<h1 className="font-heading text-xl leading-snug font-semibold sm:text-2xl [&_pre]:text-sm [&_pre]:font-normal">
										<CardFace text={displayedFront} revealed={revealed || effectiveReverse} />
									</h1>
									{revealed && (
										<>
											{shouldShowBack(current.front, current.back, effectiveReverse) && (
												<div className="mx-auto max-w-prose border-t border-[var(--study-rule)] pt-5 text-lg leading-relaxed">
													<CardFace text={displayedBack} revealed />
												</div>
											)}
											{location && <Link to={href('course', location.courseId, location.lesson.path, current.positionSeconds).replace(/^#/, '')} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>{current.positionSeconds === null ? tr('Open the lesson', 'Abrir a aula') : tr(`Open the lesson at ${formatDuration(current.positionSeconds)}`, `Abrir a aula em ${formatDuration(current.positionSeconds)}`)}<ArrowUpRight aria-hidden="true" /></Link>}
										</>
									)}
								</div>
							)}
						</div>
						{!sessionEditing && (revealed ? (
							practice ? (
								<div className="mx-auto grid max-w-md grid-cols-2 gap-3">
									<Button variant="outline" size="lg" className="min-h-12 transition-none active:scale-[0.98]" onClick={() => rate('again')} aria-keyshortcuts="1">{tr('Review again', 'Revisar de novo')}</Button>
									<Button size="lg" className="min-h-12 transition-none active:scale-[0.98]" onClick={() => rate('good')} aria-keyshortcuts="3">{tr('Got it', 'Acertei')}</Button>
								</div>
							) : (
								<div className="space-y-3">
									<div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
										{REVIEW_RATINGS.map((rating, index) => (
											<Button
												key={rating}
												variant={rating === 'good' ? 'default' : 'outline'}
												size="lg"
												className="h-auto min-h-14 flex-col gap-0.5 py-2 transition-none active:scale-[0.98]"
												disabled={review.isPending}
												onClick={() => rate(rating)}
												aria-keyshortcuts={String(index + 1)}
											>
												<span>{ratingLabel(rating)}<kbd aria-hidden="true" className="ml-1.5 hidden font-sans text-xs font-normal opacity-60 sm:inline">{index + 1}</kbd></span>
												<span className="text-xs font-normal opacity-80">{previewIntervalLabel(current.intervalDays, rating)}</span>
											</Button>
										))}
									</div>
									{review.error && (
										<div role="alert" className="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-card px-4 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between">
											<p className="min-w-0 flex-1 text-destructive">{tr('Could not save the rating. This card is still in the session; try again or pick another rating.', 'Não foi possível salvar a avaliação. O cartão ainda está nesta sessão; tente novamente ou escolha outra avaliação.')}</p>
											{review.variables && review.variables.cardId === current.cardId && (
												<Button ref={retryRef} type="button" variant="outline" size="sm" className="shrink-0 self-start sm:self-center" disabled={review.isPending} onClick={() => rate(review.variables!.rating)}>
													{tr('Try again', 'Tentar novamente')}
												</Button>
											)}
										</div>
									)}
								</div>
							)
						) : (
							<div className="flex flex-col items-center gap-2">
								{/* eslint-disable-next-line jsx-a11y/no-autofocus -- the session is keyboard-first; focus starts on its one action */}
								<Button size="lg" className="min-h-12 px-10" autoFocus onClick={() => setRevealed(true)} aria-keyshortcuts="Space Enter">{tr('Show answer', 'Mostrar resposta')}</Button>
								<p className="hidden text-sm text-muted-foreground sm:block">{tr('or press Space', 'ou aperte Espaço')}</p>
							</div>
						))}
						{!practice && <ReviewHistory cardId={current.cardId} nextDue={current.nextDue} now={now} />}
					</>
				) : (
					<div className="study-surface space-y-5 px-6 py-10 text-center">
						<h1 className="font-heading text-3xl font-semibold">{tr('Session done', 'Sessão concluída')}</h1>
						<p className="text-muted-foreground">{formatCount(done, tr('card reviewed.', 'cartão revisado.'), tr('cards reviewed.', 'cartões revisados.'))}</p>
						{!practice && done > 0 && (
							<ul className="flex flex-wrap justify-center gap-x-5 gap-y-1 text-sm text-muted-foreground">
								{REVIEW_RATINGS.filter((rating) => tally[rating]).map((rating) => <li key={rating}>{ratingLabel(rating)} <span className="font-medium text-foreground tabular-nums">{tally[rating]}</span></li>)}
							</ul>
						)}
						<div className="flex flex-wrap justify-center gap-2">
							<Button size="lg" onClick={leave}>{tr('Back to the deck', 'Voltar ao baralho')}</Button>
							{!practice && missedCards.length > 0 && (
								<Button size="lg" variant="secondary" onClick={() => startSession(missedCards, true)}>
									{tr(`Re-study missed (${missedCards.length})`, `Revisar errados (${missedCards.length})`)}
								</Button>
							)}
							{cards.length > 0 && <Button size="lg" variant="outline" onClick={() => startSession(cards, true)}>{tr('Practice all cards', 'Praticar todos')}</Button>}
						</div>
					</div>
				)}
			</div>
		);
	}

	return (
		<div className="space-y-8">
			<Link to="/review" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" aria-hidden="true" />{tr('All decks', 'Todos os baralhos')}</Link>
			<PageHeader icon={Layers} title={courseId === ALL ? tr('All due cards', 'Todos os cartões a vencer') : tr(`${title} cards`, `Cartões de ${title}`)} description={formatCount(cards.length, courseId === ALL ? tr('card across all courses.', 'cartão em todos os cursos.') : tr('card in this deck.', 'cartão neste baralho.'), courseId === ALL ? tr('cards across all courses.', 'cartões em todos os cursos.') : tr('cards in this deck.', 'cartões neste baralho.'))} />

			<Tabs defaultValue="study">
				<TabsList variant="line" aria-label={tr('Deck sections', 'Seções do baralho')}>
					<TabsTrigger value="study">{tr('Study', 'Estudar')}</TabsTrigger>
					<TabsTrigger value="browse">{tr('Browse cards', 'Gerenciar cartões')} ({cards.length})</TabsTrigger>
				</TabsList>
				<TabsContent value="study" className="space-y-6 pt-5">
					{cards.length > 0 && <StageSummaryBar counts={stageCounts} />}
					<section aria-labelledby="due-heading" className="space-y-5 rounded-xl border border-[var(--study-rule)] bg-card p-5 sm:p-6">
						<div className="flex flex-wrap items-center justify-between gap-6">
							<div>
								<h2 id="due-heading" className="text-base font-semibold">{due.length === 0 ? tr('Nothing is due right now', 'Nada vence agora') : formatCount(due.length, tr('card is due', 'cartão vence agora'), tr('cards are due', 'cartões vencem agora'))}</h2>
								<p className="mt-1 text-sm text-muted-foreground">{due.length === 0 ? tr('Cards come back when they are due, or practice the whole deck anytime.', 'Os cartões voltam quando vencerem, ou pratique o baralho todo a qualquer hora.') : tr(`About ${Math.max(1, Math.round(due.length / 3))} min.`, `Cerca de ${Math.max(1, Math.round(due.length / 3))} min.`)}</p>
							</div>
							<div className="flex flex-wrap gap-2">
								{due.length > 0 && <Button size="lg" className="px-8" onClick={() => startSession(due, false)}>{tr('Start review', 'Começar revisão')}</Button>}
								{cards.length > 0 && <Button size="lg" variant={due.length === 0 ? 'default' : 'outline'} onClick={() => startSession(cards, true)}>{tr(`Practice all (${cards.length})`, `Praticar todos (${cards.length})`)}</Button>}
							</div>
						</div>
						{cards.length > 0 && (!allClozeOnly || clozeCards.length > 0) && (
							<div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--study-rule)] pt-4">
								{!allClozeOnly ? (
									<label className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 text-sm font-medium text-foreground">
										<input
											type="checkbox"
											role="switch"
											aria-checked={reverse}
											checked={reverse}
											onChange={(event) => setReverse(event.target.checked)}
											className="peer sr-only"
										/>
										<span aria-hidden="true" className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-border-strong/45 transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] peer-checked:bg-primary">
											<span className={cn('size-3.5 translate-x-0.5 rounded-full bg-card shadow-xs transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]', reverse && 'translate-x-[1.125rem]')} />
										</span>
										{tr('Reverse cards (Back → Front)', 'Inverter cartões (Verso → Frente)')}
									</label>
								) : <span />}
								{clozeCards.length > 0 && (
									<span className="text-xs text-muted-foreground tabular-nums">
										{formatCount(clozeCards.length, tr('Cloze card in deck', 'cartão Cloze neste baralho'), tr('Cloze cards in deck', 'cartões Cloze neste baralho'))}
									</span>
								)}
							</div>
						)}
					</section>
					<div className="flex flex-wrap items-center gap-2 border-t border-[var(--study-rule)] pt-4">
						{courseId !== GONE && courseId !== ALL && <Link to={`/course/${encodeURIComponent(courseId)}`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>{tr('Open the course', 'Abrir o curso')}<ArrowUpRight aria-hidden="true" /></Link>}
						{deckAnkiUrl && (
							<a href={deckAnkiUrl} download={`${slug}-anki.tsv`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
								<Download className="size-4" aria-hidden="true" />{tr('Export Anki (.tsv)', 'Exportar Anki (.tsv)')}
							</a>
						)}
						{deckClozeUrl && (
							<a href={deckClozeUrl} download={`${slug}-cloze-anki.tsv`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
								<Download className="size-4" aria-hidden="true" />{tr('Export Anki Cloze (.tsv)', 'Exportar Anki Cloze (.tsv)')}
							</a>
						)}
						{deckMdUrl && (
							<a href={deckMdUrl} download={`${slug}.md`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
								<Download className="size-4" aria-hidden="true" />{tr('Export Markdown (.md)', 'Exportar Markdown (.md)')}
							</a>
						)}
					</div>
				</TabsContent>
				<TabsContent value="browse" className="space-y-4 pt-5">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
							<div role="search" className="relative min-w-0 basis-full sm:max-w-xs sm:flex-1">
								<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
								<Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tr('Search cards', 'Buscar cartões')} aria-label={tr('Search cards', 'Buscar cartões')} className="pl-9" />
							</div>
							<div role="group" aria-label={tr('Card filter', 'Filtro de cartões')} className="inline-flex max-w-full flex-wrap rounded-[var(--radius)] border border-[var(--study-rule)] bg-panel p-0.5">
								{([
									['all', tr('All', 'Todos')],
									['due', tr('Due', 'A vencer')],
									['scheduled', tr('Scheduled', 'Agendados')],
									['new', tr('New', 'Novos')],
									['mastered', tr('Mastered', 'Dominados')]
								] as const).map(([value, label]) => (
									<button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)} className={cn('min-h-11 min-w-11 rounded-[calc(var(--radius)-2px)] px-2.5 text-xs font-medium transition-colors', filter === value ? 'bg-card font-semibold text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground')}>{label}</button>
								))}
							</div>
						</div>
						{courseLessons.length > 0 && !creating && (
							<Button type="button" size="sm" onClick={() => { setEditing(null); setCreatePreviewRevealed(false); setCreating({ mediaId: courseLessons[0].mediaId, front: '', back: '' }); }}>
								<Plus className="size-4" aria-hidden="true" />{tr('New card', 'Novo cartão')}
							</Button>
						)}
					</div>
					{creating && courseLessons.length > 0 && (
						<form onSubmit={submitCreate} className="space-y-3 rounded-xl border border-[var(--study-rule)] bg-card p-4" aria-label={tr('New card', 'Novo cartão')}>
							{courseLessons.length > 1 && (
								<div className="space-y-1">
									<Label htmlFor="browse-create-lesson" className="text-xs text-muted-foreground">{tr('Lesson', 'Aula')}</Label>
									<select
										id="browse-create-lesson"
										value={creating.mediaId}
										onChange={(event) => setCreating({ ...creating, mediaId: event.target.value })}
										className="block h-11 max-w-xs truncate rounded-[var(--radius)] border border-input bg-background px-2.5 text-xs"
									>
										{courseLessons.map((lesson) => <option key={lesson.mediaId} value={lesson.mediaId}>{lesson.title}</option>)}
									</select>
								</div>
							)}
							<div className="space-y-1.5">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<Label htmlFor="browse-create-front">{tr('Front', 'Frente')}</Label>
									<Button
										type="button"
										variant="outline"
										size="xs"
										onClick={() => applyClozeToField(createFrontRef, creating.front, (nextFront) => setCreating({ ...creating, front: nextFront }))}
										aria-keyshortcuts="Control+Shift+C"
									>
										{tr('Cloze', 'Cloze')} <span className="font-mono text-xs opacity-75">{'{{c1::…}}'}</span>
									</Button>
								</div>
								<textarea ref={createFrontRef} id="browse-create-front" rows={2} maxLength={4000} required value={creating.front} onChange={(event) => setCreating({ ...creating, front: event.target.value })} className="w-full rounded-lg border border-input bg-background p-2.5 text-sm" />
							</div>
							<div className="space-y-1.5">
								<Label htmlFor="browse-create-back">{tr('Back', 'Verso')}</Label>
								<textarea id="browse-create-back" rows={3} maxLength={4000} required={!hasCloze(creating.front)} value={creating.back} onChange={(event) => setCreating({ ...creating, back: event.target.value })} className="w-full rounded-lg border border-input bg-background p-2.5 text-sm" />
							</div>
							{creating.front.trim() && (hasCloze(creating.front) || /[*_`]/.test(creating.front)) && (
								<div className="space-y-1.5 rounded-lg border border-[var(--study-rule)] bg-panel/50 p-3 text-sm">
									<div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
										<span>{tr('Live preview', 'Pré-visualização')}</span>
										<Button type="button" variant="ghost" size="xs" onClick={() => setCreatePreviewRevealed((v) => !v)}>
											<Eye className="size-3.5" aria-hidden="true" />
											{createPreviewRevealed ? tr('Question view', 'Ver pergunta') : tr('Answer view', 'Ver resposta')}
										</Button>
									</div>
									<CardFace text={creating.front} revealed={createPreviewRevealed} className="font-medium" />
								</div>
							)}
							{createCard.error && <p role="alert" className="text-sm text-destructive">{createCard.error.message}</p>}
							<div className="flex justify-end gap-2">
								<Button type="button" variant="outline" size="sm" onClick={() => setCreating(null)}>{tr('Cancel', 'Cancelar')}</Button>
								<Button type="submit" size="sm" disabled={createCard.isPending || !creating.front.trim() || !resolvedCreateBack}>{createCard.isPending ? tr('Saving…', 'Salvando…') : tr('Save card', 'Salvar cartão')}</Button>
							</div>
						</form>
					)}
					{courseLessons.length > 0 && (
						<AnkiImportPanel fixedCourse={{ title, lessons: courseLessons }} existingCards={cards} onImported={onSyncNow} compact />
					)}
					{(saveEdit.error || remove.error) && (
						<p role="alert" className="text-sm text-destructive">{saveEdit.error?.message || remove.error?.message}</p>
					)}
					{editing && (
						<form onSubmit={submitEdit} className="space-y-3 rounded-xl border bg-card p-4" aria-label={tr('Edit card', 'Editar cartão')}>
							<div className="space-y-1.5">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<Label htmlFor="review-edit-front">{tr('Front', 'Frente')}</Label>
									<Button
										type="button"
										variant="outline"
										size="xs"
										onClick={() => applyClozeToField(browseFrontRef, editing.front, (nextFront) => setEditing({ ...editing, front: nextFront }))}
									>
										{tr('Cloze', 'Cloze')} <span className="font-mono text-xs opacity-75">{'{{c1::…}}'}</span>
									</Button>
								</div>
								<textarea ref={browseFrontRef} id="review-edit-front" rows={2} maxLength={4000} required value={editing.front} onChange={(event) => setEditing({ ...editing, front: event.target.value })} className="w-full rounded-lg border border-input bg-background p-2.5 text-sm" />
							</div>
							<div className="space-y-1.5">
								<Label htmlFor="review-edit-back">{tr('Back', 'Verso')}</Label>
								<textarea id="review-edit-back" rows={3} maxLength={4000} required value={editing.back} onChange={(event) => setEditing({ ...editing, back: event.target.value })} className="w-full rounded-lg border border-input bg-background p-2.5 text-sm" />
							</div>
							<div className="flex justify-end gap-2">
								<Button type="button" variant="outline" size="sm" onClick={() => setEditing(null)}>{tr('Cancel', 'Cancelar')}</Button>
								<Button type="submit" size="sm" disabled={saveEdit.isPending || !editing.front.trim() || !editing.back.trim()}>{saveEdit.isPending ? tr('Saving…', 'Salvando…') : tr('Save card', 'Salvar cartão')}</Button>
							</div>
						</form>
					)}
					{visibleCards.length === 0 ? (
						<p className="text-sm text-muted-foreground">{tr('No cards match this filter.', 'Nenhum cartão corresponde a este filtro.')}</p>
					) : (
						<ul className="divide-y divide-[var(--study-rule)] rounded-xl border border-[var(--study-rule)] bg-card">
							{visibleCards.map((card) => {
								const loc = findLessonLocation(catalog.data ?? null, card.mediaId);
								const isDue = card.nextDue <= now;
								const stage = cardStage(card, now);
								const isCloze = hasCloze(card.front);
								return (
									<li key={card.cardId} className="flex items-start gap-3 p-4">
										<div className="min-w-0 flex-1 space-y-2">
											<CardFace text={card.front} revealed className="font-medium text-foreground" />
											{shouldShowBack(card.front, card.back, false) && (
												<div className="border-l-2 border-[var(--study-rule)] pl-3">
													<CardFace text={card.back} revealed className="text-sm text-muted-foreground" />
												</div>
											)}
											<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
												<span className="inline-flex items-center gap-1.5 font-medium text-foreground">
													<span aria-hidden="true" className={cn('size-2 rounded-full', STAGE_DOT_CLASS[stage])} />
													{stageLabel(stage)}
												</span>
												{isCloze && (
													<span className="rounded bg-warning-tint px-1.5 py-0.5 text-[11px] font-medium text-warning">
														{tr('Cloze', 'Cloze')}
													</span>
												)}
												{card.intervalDays > 0 && (
													<span className="tabular-nums">{tr(`Interval: ${card.intervalDays}d`, `Intervalo: ${card.intervalDays}d`)}</span>
												)}
												<span className={isDue ? 'font-medium text-primary' : undefined}>{isDue ? tr('Due now', 'Vence agora') : tr(`Due ${new Date(card.nextDue * 1000).toLocaleDateString(getLocale(), { dateStyle: 'medium' })}`, `Vence em ${new Date(card.nextDue * 1000).toLocaleDateString(getLocale(), { dateStyle: 'medium' })}`)}</span>
												{loc && <Link to={href('course', loc.courseId, loc.lesson.path, card.positionSeconds).replace(/^#/, '')} className="hover:text-foreground hover:underline">{loc.lesson.title}{card.positionSeconds !== null ? ` · ${formatDuration(card.positionSeconds)}` : ''}</Link>}
											</div>
										</div>
										<Button type="button" variant="ghost" size="icon" onClick={() => setEditing({ cardId: card.cardId, front: card.front, back: card.back })} aria-label={tr(`Edit card: ${card.front}`, `Editar cartão: ${card.front}`)}><Pencil className="size-4" aria-hidden="true" /></Button>
										<Button type="button" variant="ghost" size="icon" disabled={remove.isPending} onClick={() => setDeleting(card)} aria-label={tr(`Delete card: ${card.front}`, `Excluir cartão: ${card.front}`)}><Trash2 className="size-4" aria-hidden="true" /></Button>
									</li>
								);
							})}
						</ul>
					)}
				</TabsContent>
			</Tabs>
			<ConfirmDelete
				open={deleting !== null}
				onOpenChange={(open) => !open && setDeleting(null)}
				title={tr('Delete this card?', 'Excluir este cartão?')}
				description={tr('The card is removed for good. The lesson and your progress stay as they are.', 'O cartão será removido para sempre. A aula e o progresso continuam como estão.')}
				label={tr('Delete card', 'Excluir cartão')}
				pending={remove.isPending}
				onConfirm={() => { if (deleting) remove.mutate(deleting.cardId); }}
			/>
		</div>
	);
}

/** Compact history for the card on screen: rating, interval before it, when it happened. */
function ReviewHistory({ cardId, nextDue, now }: { cardId: string; nextDue: number; now: number }) {
	const history = useQuery({ queryKey: ['flashcard-reviews', cardId], queryFn: () => transport.listFlashcardReviews(cardId, 8) });
	const date = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(getLocale(), { dateStyle: 'medium' });

	if (history.isPending) return <p role="status" className="text-sm text-muted-foreground">{tr('Loading review history…', 'Carregando histórico de revisões…')}</p>;
	if (history.error) return <p role="alert" className="text-sm text-destructive">{history.error.message}</p>;
	const reviews = history.data?.items ?? [];
	const total = history.data?.total ?? 0;
	if (total === 0) return <p className="text-sm text-muted-foreground">{tr('This card has not been reviewed yet.', 'Este cartão ainda não foi revisado.')}</p>;

	return (
		<section aria-labelledby={`reviews-${cardId}`} className="border-t border-[var(--study-rule)] pt-3 text-sm">
			<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
				<h2 id={`reviews-${cardId}`} className="font-semibold">{formatCount(total, tr('review', 'revisão'), tr('reviews', 'revisões'))}</h2>
				<p className="text-xs text-muted-foreground">
					{tr(`Last ${date(reviews[0]?.reviewedAt ?? 0)} · next ${nextDue <= now ? 'now' : date(nextDue)}`, `Última em ${date(reviews[0]?.reviewedAt ?? 0)} · próxima ${nextDue <= now ? 'agora' : date(nextDue)}`)}
				</p>
			</div>
			<ol className="mt-2 space-y-1">
				{reviews.map((review) => (
					<li key={review.reviewId} className="flex flex-wrap items-baseline gap-x-2 text-xs">
						<span className="font-medium">{ratingLabel(review.rating)}</span>
						<span className="text-muted-foreground">{tr(`${review.previousIntervalDays} d before`, `${review.previousIntervalDays} d antes`)}</span>
						<time dateTime={new Date(review.reviewedAt * 1000).toISOString()} className="ml-auto text-muted-foreground">{date(review.reviewedAt)}</time>
					</li>
				))}
			</ol>
		</section>
	);
}
