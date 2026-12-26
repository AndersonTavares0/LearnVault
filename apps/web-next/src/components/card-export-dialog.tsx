import { useEffect, useMemo, useState } from 'react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { OptionSelect } from '@/components/option-select';
import { cardStage, cardsToClozeTsv, cardsToCsv, cardsToMarkdown, cardsToTsv, hasCloze } from '@/lib/cards';
import { formatCount } from '@/lib/catalog';
import { tr } from '@/lib/i18n';
import { findLessonLocation } from '@/lib/router';
import type { Catalog, Flashcard } from '@/lib/transport';
import { cn } from '@/lib/utils';

type ExportFormat = 'anki' | 'cloze' | 'markdown' | 'csv';

function slugify(value: string): string {
	return value
		.normalize('NFD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '') || 'learnvault-cards';
}

function useBlobUrl(content: string | null, mime: string): string | null {
	const url = useMemo(() => {
		if (content === null || typeof URL.createObjectURL !== 'function') return null;
		return URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
	}, [content, mime]);
	useEffect(() => () => {
		if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
	}, [url]);
	return url;
}

type DeckOption = { id: string; title: string; count: number };

export function CardExportDialog({
	open,
	onOpenChange,
	cards,
	catalog,
	now,
	initialDeckId = '__all'
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	cards: Flashcard[];
	catalog: Catalog | null;
	now: number;
	initialDeckId?: string;
}) {
	const [deckId, setDeckId] = useState(initialDeckId);
	const [format, setFormat] = useState<ExportFormat>('anki');
	const [includeSuspended, setIncludeSuspended] = useState(true);

	const deckOptions = useMemo<DeckOption[]>(() => {
		if (!open) return [{ id: '__all', title: tr('All decks', 'Todos os baralhos'), count: cards.length }];
		const map = new Map<string, DeckOption>();
		for (const card of cards) {
			const loc = findLessonLocation(catalog, card.mediaId);
			const id = loc?.courseId ?? '__gone';
			const title = loc?.courseTitle ?? tr('Lessons no longer in the library', 'Aulas que não estão mais na biblioteca');
			const existing = map.get(id);
			if (existing) existing.count += 1;
			else map.set(id, { id, title, count: 1 });
		}
		return [
			{ id: '__all', title: tr('All decks', 'Todos os baralhos'), count: cards.length },
			...[...map.values()].sort((a, b) => a.title.localeCompare(b.title))
		];
	}, [open, cards, catalog]);

	const hasBlanks = useMemo(() => open && cards.some((card) => hasCloze(card.front)), [open, cards]);
	const activeDeck = deckOptions.find((option) => option.id === deckId) ?? deckOptions[0];

	const filtered = useMemo(() => {
		if (!open) return [];
		return cards.filter((card) => {
			if (!includeSuspended && card.suspended) return false;
			if (format === 'cloze' && !hasCloze(card.front)) return false;
			if (activeDeck.id === '__all') return true;
			const loc = findLessonLocation(catalog, card.mediaId);
			return (loc?.courseId ?? '__gone') === activeDeck.id;
		});
	}, [open, cards, includeSuspended, format, activeDeck.id, catalog]);

	const { content, mime, filename } = useMemo(() => {
		const base = activeDeck.id === '__all' ? 'learnvault-cards' : slugify(activeDeck.title);
		if (!open || filtered.length === 0) return { content: null, mime: 'text/plain', filename: `${base}.txt` };
		const enriched = filtered.map((card) => {
			const loc = findLessonLocation(catalog, card.mediaId);
			const stage = cardStage(card, now);
			return {
				front: card.front,
				back: card.back,
				tags: loc ? [loc.courseTitle, loc.lesson.title] : undefined,
				deckName: loc?.courseTitle ?? tr('Library', 'Biblioteca'),
				lessonTitle: loc?.lesson.title,
				state: card.suspended ? 'suspended' : stage,
				nextDue: card.nextDue ? new Date(card.nextDue * 1000).toISOString().slice(0, 10) : '',
				suspended: Boolean(card.suspended)
			};
		});
		if (format === 'markdown') {
			return {
				content: cardsToMarkdown(enriched, activeDeck.id === '__all' ? tr('LearnVault flashcards', 'Cartões do LearnVault') : activeDeck.title),
				mime: 'text/markdown',
				filename: `${base}.md`
			};
		}
		if (format === 'csv') {
			return {
				content: cardsToCsv(enriched),
				mime: 'text/csv',
				filename: `${base}.csv`
			};
		}
		const cloze = format === 'cloze';
		return {
			content: (cloze ? cardsToClozeTsv : cardsToTsv)(enriched, { deckName: activeDeck.id === '__all' ? undefined : activeDeck.title, includeTags: true }),
			mime: 'text/tab-separated-values',
			filename: cloze ? `${base}-cloze.txt` : `${base}.txt`
		};
	}, [open, activeDeck, filtered, catalog, format, now]);

	const downloadUrl = useBlobUrl(open ? content : null, mime);

	const formats: { id: ExportFormat; title: string; description: string }[] = [
		{
			id: 'anki',
			title: tr('Anki · tab-separated text', 'Anki · texto separado por tab'),
			description: tr('Every card. Import in Anki via File › Import.', 'Todos os cartões. Importe no Anki em Arquivo › Importar.')
		},
		...(hasBlanks ? [{
			id: 'cloze' as const,
			title: tr('Anki · Cloze notes', 'Anki · notas Cloze'),
			description: tr('Only the cards with blanks, ready for Anki’s Cloze note type.', 'Só os cartões com lacunas, prontos para o tipo Cloze do Anki.')
		}] : []),
		{
			id: 'markdown',
			title: 'Markdown',
			description: tr('One file per deck, with the source lesson and timestamp.', 'Um arquivo por baralho, com a aula e o tempo de origem.')
		},
		{
			id: 'csv',
			title: 'CSV',
			description: tr('For spreadsheets. Includes state and next review date.', 'Para planilhas. Inclui estado e próxima revisão.')
		}
	];

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-[460px]">
				<DialogHeader>
					<DialogTitle className="text-base font-semibold">{tr('Export cards', 'Exportar cartões')}</DialogTitle>
				</DialogHeader>
				<div className="min-w-0 space-y-4">
					<OptionSelect
						aria-label={tr('Deck to export', 'Baralho para exportar')}
						className="w-full"
						value={activeDeck.id}
						onChange={setDeckId}
						items={deckOptions.map((option) => ({ value: option.id, label: `${option.title} · ${formatCount(option.count, tr('card', 'cartão'), tr('cards', 'cartões'))}` }))}
					/>

					<fieldset className="space-y-2">
						<legend className="sr-only">{tr('Export format', 'Formato de exportação')}</legend>
						{formats.map((item) => {
							const selected = format === item.id;
							return (
								<div
									key={item.id}
									className={cn(
										'flex items-start gap-3 rounded-lg border p-3 transition-colors',
										selected ? 'border-border-strong bg-[var(--segment)]' : 'border-border hover:border-border-strong'
									)}
								>
									<input
										id={`export-format-${item.id}`}
										type="radio"
										name="export-format"
										value={item.id}
										checked={selected}
										onChange={() => setFormat(item.id)}
										className="mt-1 size-4 shrink-0 accent-foreground"
									/>
									<label htmlFor={`export-format-${item.id}`} className="min-w-0 flex-1 cursor-pointer">
										<span className="block text-sm font-medium text-foreground">{item.title}</span>
										<span className="mt-0.5 block text-xs text-muted-foreground">{item.description}</span>
									</label>
								</div>
							);
						})}
					</fieldset>

					<label className="flex min-h-9 touch:min-h-11 cursor-pointer items-center gap-2.5 text-sm text-foreground">
						<input
							type="checkbox"
							checked={includeSuspended}
							onChange={(event) => setIncludeSuspended(event.target.checked)}
							className="size-4 shrink-0 accent-foreground"
						/>
						{tr('Include suspended', 'Incluir suspensos')}
					</label>

					<div className="flex flex-wrap justify-end gap-2 pt-1">
						<Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{tr('Cancel', 'Cancelar')}</Button>
						{downloadUrl ? (
							<a
								href={downloadUrl}
								download={filename}
								onClick={() => onOpenChange(false)}
								className={cn(buttonVariants(), 'max-w-full')}
							>
								<span className="truncate">{tr(`Download ${filename}`, `Baixar ${filename}`)}</span>
							</a>
						) : (
							<Button type="button" disabled>{tr('No cards to export', 'Nenhum cartão para exportar')}</Button>
						)}
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
}
