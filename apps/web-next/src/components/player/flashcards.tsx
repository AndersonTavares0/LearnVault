import { QueryFailure } from '@/components/query-failure';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, ChevronDown, Eye, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import { CardFace } from '@/components/card-face';
import { ConfirmDelete } from '@/components/confirm-delete';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { REVIEW_RATINGS, extractClozeAnswers, hasCloze, insertCloze, previewIntervalLabel, ratingLabel } from '@/lib/cards';
import { tr } from '@/lib/i18n';
import { formatDuration } from '@/lib/player';
import { transport, type Flashcard, type ReviewRating } from '@/lib/transport';

const nowSeconds = () => Math.floor(Date.now() / 1000);

function dueLabel(nextDue: number, now: number): string {
	const diff = nextDue - now;
	if (diff <= 0) return tr('Due now', 'Para revisar agora');
	const hours = Math.round(diff / 3600);
	if (hours < 24) return tr(`In ${Math.max(1, hours)} h`, `Em ${Math.max(1, hours)} h`);
	return tr(`In ${Math.round(diff / 86400)} days`, `Em ${Math.round(diff / 86400)} dias`);
}

function shouldShowBack(front: string, back: string): boolean {
	const trimmed = back.trim();
	if (!trimmed) return false;
	if (!hasCloze(front)) return true;
	const autoBack = extractClozeAnswers(front).map((item) => item.answer).join(' · ').trim();
	return trimmed !== autoBack;
}

/** Spaced-repetition cards for one lesson: add a card, review what is due, and the full deck below. */
export function Flashcards({
	mediaId,
	courseId,
	currentTime = 0,
	addRequest = 0,
	cardSeed,
	onSeek
}: {
	mediaId: string;
	courseId?: string;
	currentTime?: number;
	addRequest?: number;
	cardSeed?: { key: number; back: string; position: number | null } | null;
	onSeek?: (seconds: number) => void;
}) {
	const client = useQueryClient();
	const key = ['flashcards', mediaId] as const;
	const cards = useQuery({ queryKey: key, queryFn: () => transport.listFlashcards(mediaId) });
	const [deck, setDeck] = useState(false);
	const [revealed, setRevealed] = useState(false);
	const [previewRevealed, setPreviewRevealed] = useState(false);
	const [form, setForm] = useState<{ cardId: string | null; front: string; back: string; position: number | null } | null>(null);
	const [deleting, setDeleting] = useState<Flashcard | null>(null);
	const [now, setNow] = useState(nowSeconds);
	const frontRef = useRef<HTMLTextAreaElement>(null);
	// The lesson's "Card" button asks this panel to open a blank card at the player time.
	const [lastRequest, setLastRequest] = useState(addRequest);
	if (addRequest !== lastRequest) {
		setLastRequest(addRequest);
		setForm({ cardId: null, front: '', back: '', position: Math.floor(currentTime) });
	}
	const [lastSeed, setLastSeed] = useState(cardSeed?.key ?? 0);
	if (cardSeed && cardSeed.key !== lastSeed) {
		setLastSeed(cardSeed.key);
		setForm({ cardId: null, front: '', back: cardSeed.back, position: cardSeed.position });
	}
	useEffect(() => {
		const timer = setInterval(() => setNow(nowSeconds()), 10_000);
		return () => clearInterval(timer);
	}, []);

	const patch = (card: Flashcard) => client.setQueryData<Flashcard[]>(key, (list = []) => (list.some((item) => item.cardId === card.cardId) ? list.map((item) => (item.cardId === card.cardId ? card : item)) : [...list, card]));
	const reviewBox = useRef<HTMLDivElement>(null);
	const review = useMutation({
		mutationFn: ({ cardId, rating }: { cardId: string; rating: ReviewRating }) => transport.reviewFlashcard(cardId, rating),
		onSuccess: (card) => {
			patch(card);
			setRevealed(false);
			setNow(nowSeconds());
			requestAnimationFrame(() => reviewBox.current?.focus());
		}
	});
	const [message, setMessage] = useState('');
	const save = useMutation({
		mutationFn: (input: { cardId: string | null; front: string; back: string; position: number | null }) => (input.cardId ? transport.updateFlashcard(input.cardId, input.front, input.back) : transport.createFlashcard(mediaId, input.front, input.back, input.position)),
		onSuccess: (card, variables) => {
			patch(card);
			setForm(null);
			const when = dueLabel(card.nextDue, nowSeconds());
			setMessage(variables.cardId
				? tr(`Card updated. Next review: ${when}.`, `Cartão atualizado. Próxima revisão: ${when}.`)
				: tr(`Card saved to this lesson's deck (and Review). Next review: ${when}.`, `Cartão salvo no baralho desta aula (e em Revisão). Próxima revisão: ${when}.`));
		}
	});
	const remove = useMutation({ mutationFn: (cardId: string) => transport.deleteFlashcard(cardId), onSuccess: (_, cardId) => { setDeleting(null); client.setQueryData<Flashcard[]>(key, (list = []) => list.filter((item) => item.cardId !== cardId)); } });

	const all = cards.data ?? [];
	const due = all.filter((card) => card.nextDue <= now);
	const current = due[0] ?? null;
	const error = review.error?.message || save.error?.message || remove.error?.message;

	const frontHasCloze = Boolean(form && hasCloze(form.front));
	const resolvedBack = form
		? (form.back.trim() || (frontHasCloze ? extractClozeAnswers(form.front).map((item) => item.answer).join(' · ').trim() : ''))
		: '';
	const canSave = Boolean(form && form.front.trim() && resolvedBack && !save.isPending);

	const applyCloze = () => {
		if (!form) return;
		const el = frontRef.current;
		const start = el ? el.selectionStart : form.front.length;
		const end = el ? el.selectionEnd : form.front.length;
		const next = insertCloze(form.front, start, end);
		setForm({ ...form, front: next.value });
		requestAnimationFrame(() => {
			frontRef.current?.focus();
			frontRef.current?.setSelectionRange(next.start, next.end);
		});
	};

	const submit = (event?: FormEvent) => {
		event?.preventDefault();
		if (form && canSave) save.mutate({ cardId: form.cardId, front: form.front.trim(), back: resolvedBack, position: form.position });
	};
	// Shortcuts stay inside the panel so they never fight the player's.
	const onKeyDown = (event: KeyboardEvent) => {
		const typing = (event.target as HTMLElement).closest('textarea, input');
		if (form && (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'c') { event.preventDefault(); applyCloze(); return; }
		if (form && (event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); submit(); return; }
		if (form && event.key === 'Escape') { event.preventDefault(); setForm(null); return; }
		if (typing || !current || review.isPending) return;
		if (!revealed && event.key === 'Enter') { event.preventDefault(); setRevealed(true); requestAnimationFrame(() => reviewBox.current?.focus()); }
		else if (revealed && event.key === '1') { event.preventDefault(); review.mutate({ cardId: current.cardId, rating: 'again' }); }
		else if (revealed && event.key === '2') { event.preventDefault(); review.mutate({ cardId: current.cardId, rating: 'hard' }); }
		else if (revealed && event.key === '3') { event.preventDefault(); review.mutate({ cardId: current.cardId, rating: 'good' }); }
		else if (revealed && event.key === '4') { event.preventDefault(); review.mutate({ cardId: current.cardId, rating: 'easy' }); }
	};

	return (
		// eslint-disable-next-line jsx-a11y/no-static-element-interactions -- keyboard shortcuts for the review controls inside
		<div className="space-y-4" onKeyDown={onKeyDown}>
			{!form && (
				<div className="flex flex-wrap items-center justify-between gap-2">
					<Button className="max-sm:w-full" onClick={() => setForm({ cardId: null, front: '', back: '', position: Math.floor(currentTime) })}><Plus />{tr('New card', 'Novo cartão')}</Button>
					{courseId && all.length > 0 && (
						<Link to={`/review?course=${encodeURIComponent(courseId)}`} className="inline-flex min-h-11 items-center gap-1 text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
							{tr('Open deck in Review →', 'Abrir baralho em Revisão →')}<ArrowUpRight className="size-3.5" aria-hidden="true" />
						</Link>
					)}
				</div>
			)}
			<p role="status" aria-live="polite" className="text-sm text-muted-foreground empty:hidden">{message}</p>
			{cards.isRefetchError && <QueryFailure message={cards.error.message} retry={() => void cards.refetch()} />}
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}

			{form && (
				<form onSubmit={submit} className="space-y-3 border-y border-[var(--study-rule)] py-4" aria-label={form.cardId ? tr('Edit card', 'Editar cartão') : tr('New card', 'Novo cartão')}>
					<div className="space-y-2">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<Label htmlFor="card-front">{tr('Front: question or concept', 'Frente: pergunta ou conceito')}</Label>
							<Button type="button" variant="outline" size="xs" onClick={applyCloze} aria-keyshortcuts="Control+Shift+C" title={tr('Wrap selected text as Cloze (Ctrl+Shift+C)', 'Transformar seleção em Cloze (Ctrl+Shift+C)')}>
								{tr('Cloze', 'Cloze')} <span className="font-mono text-xs opacity-75">{'{{c1::…}}'}</span>
							</Button>
						</div>
						{/* eslint-disable-next-line jsx-a11y/no-autofocus -- the form opens on request */}
						<textarea ref={frontRef} id="card-front" autoFocus rows={2} maxLength={4000} required value={form.front} onChange={(event) => setForm({ ...form, front: event.target.value })} className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm leading-relaxed" />
					</div>
					<div className="space-y-2">
						<Label htmlFor="card-back">{tr('Back: answer or explanation', 'Verso: resposta ou explicação')}</Label>
						<textarea id="card-back" rows={3} maxLength={4000} required={!frontHasCloze} value={form.back} onChange={(event) => setForm({ ...form, back: event.target.value })} className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm leading-relaxed" />
					</div>
					{cardSeed && form.back === cardSeed.back && <p className="text-xs font-medium text-primary">{tr('Pre-filled from your note — add a recall question above.', 'Preenchido da sua nota — adicione a pergunta de revisão acima.')}</p>}
					{form.position !== null && <p className="text-xs text-muted-foreground">{tr(`Linked to this lesson at ${formatDuration(form.position)}.`, `Vinculado a esta aula em ${formatDuration(form.position)}.`)}</p>}
					{form.front.trim() && (hasCloze(form.front) || /[*_`]/.test(form.front)) && (
						<div className="space-y-1.5 rounded-lg border border-[var(--study-rule)] bg-panel/50 p-3 text-sm">
							<div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
								<span>{tr('Live preview', 'Pré-visualização')}</span>
								<Button type="button" variant="ghost" size="xs" onClick={() => setPreviewRevealed((v) => !v)}>
									<Eye className="size-3.5" aria-hidden="true" />
									{previewRevealed ? tr('Question view', 'Ver pergunta') : tr('Answer view', 'Ver resposta')}
								</Button>
							</div>
							<CardFace text={form.front} revealed={previewRevealed} className="font-medium" />
						</div>
					)}
					<p className="text-xs text-muted-foreground">{tr('Supports **bold**, `code`, and {{c1::cloze}}. Ctrl+Shift+C wraps Cloze, Ctrl+Enter saves, Esc cancels.', 'Aceita **negrito**, `código` e {{c1::cloze}}. Ctrl+Shift+C cria Cloze, Ctrl+Enter salva, Esc cancela.')}</p>
					<div className="flex justify-end gap-2">
						<Button type="button" variant="ghost" onClick={() => setForm(null)}>{tr('Cancel', 'Cancelar')}</Button>
						<Button type="submit" disabled={!canSave}>{save.isPending ? tr('Saving…', 'Salvando…') : tr('Save card', 'Salvar cartão')}</Button>
					</div>
				</form>
			)}

			{cards.isPending ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('Loading cards…', 'Carregando cartões…')}</p>
			) : cards.isError && !cards.data ? (
				<QueryFailure message={cards.error.message} retry={() => void cards.refetch()} />
			) : (
				<>
					<div className="flex min-h-11 items-center justify-between gap-3 border-t border-[var(--study-rule)] pt-2">
						<h2 className="text-sm font-semibold">{tr('Review', 'Revisar')}</h2>
						<p className="text-xs text-muted-foreground tabular-nums">{tr(`${due.length} due · ${all.length} total`, `${due.length} para revisar · ${all.length} no total`)}</p>
					</div>
					{current ? (
						<div ref={reviewBox} tabIndex={-1} className="space-y-4 py-2 outline-none" aria-live="polite">
							<CardFace text={current.front} revealed={revealed} className="text-base font-medium" />
							{revealed ? (
								<>
									{shouldShowBack(current.front, current.back) && (
										<CardFace text={current.back} revealed className="border-t border-[var(--study-rule)] pt-4 text-sm leading-relaxed" />
									)}
									<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
										{REVIEW_RATINGS.map((rating, index) => (
											<Button
												key={rating}
												variant={rating === 'good' ? 'default' : 'outline'}
												className="h-auto min-h-11 flex-col gap-0.5 py-2"
												onClick={() => review.mutate({ cardId: current.cardId, rating })}
												disabled={review.isPending}
												aria-keyshortcuts={String(index + 1)}
											>
												<span>{ratingLabel(rating)} ({index + 1})</span>
												<span className="text-xs font-normal opacity-80">{previewIntervalLabel(current.intervalDays, rating)}</span>
											</Button>
										))}
									</div>
								</>
							) : (
								<Button onClick={() => { setRevealed(true); requestAnimationFrame(() => reviewBox.current?.focus()); }} aria-keyshortcuts="Enter">{tr('Show answer', 'Mostrar resposta')}</Button>
							)}
						</div>
					) : (
						<p className="text-sm text-muted-foreground">{all.length ? tr('Nothing to review right now. Cards come back when they are due.', 'Nada para revisar agora. Os cartões voltam quando vencerem.') : tr('No cards yet. Turn a key idea into a question.', 'Ainda não há cartões. Transforme uma ideia-chave em pergunta.')}</p>
					)}
					{all.length > 0 && (
						<details open={deck} className="group border-t border-[var(--study-rule)]">
							<summary onClick={(event) => { event.preventDefault(); setDeck(!deck); }} className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">{tr(`All cards in this lesson (${all.length})`, `Todos os cartões desta aula (${all.length})`)}<ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" /></summary>
							{deck && <ul className="divide-y divide-[var(--study-rule)]">
								{all.map((card) => (
									<li key={card.cardId} className="flex items-start gap-1 py-2">
										<div className="min-w-0 flex-1 space-y-1 py-2">
											<CardFace text={card.front} revealed className="text-sm font-medium" />
											<CardFace text={card.back} revealed className="text-sm text-muted-foreground" />
											<div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
												{card.positionSeconds !== null && (
													onSeek ? (
														<button
															type="button"
															onClick={() => onSeek(card.positionSeconds!)}
															className="inline-flex min-h-11 items-center rounded-md px-1 font-medium text-foreground underline underline-offset-4 hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
															aria-label={tr(`Play from ${formatDuration(card.positionSeconds)}`, `Reproduzir de ${formatDuration(card.positionSeconds)}`)}
														>
															{`${tr('At', 'Em')} ${formatDuration(card.positionSeconds)}`}
														</button>
													) : (
														<span>{`${tr('At', 'Em')} ${formatDuration(card.positionSeconds)}`}</span>
													)
												)}
												{card.positionSeconds !== null && <span aria-hidden="true">·</span>}
												<span>{dueLabel(card.nextDue, now)}</span>
											</div>
										</div>
										<Button variant="ghost" size="icon" className="text-muted-foreground" onClick={() => setForm({ cardId: card.cardId, front: card.front, back: card.back, position: card.positionSeconds })} aria-label={tr(`Edit card: ${card.front}`, `Editar cartão: ${card.front}`)}><Pencil /></Button>
										<Button variant="ghost" size="icon" className="-mr-2 text-muted-foreground" onClick={() => setDeleting(card)} disabled={remove.isPending} aria-label={tr(`Delete card: ${card.front}`, `Excluir cartão: ${card.front}`)}><Trash2 /></Button>
									</li>
								))}
							</ul>}
						</details>
					)}
				</>
			)}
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
