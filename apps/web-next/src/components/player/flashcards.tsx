import { QueryFailure } from '@/components/query-failure';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import { CardFace } from '@/components/card-face';
import { timeChip } from '@/components/player/player-panel';
import { useDraft } from '@/components/player/study-drafts';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { useStore } from '@/hooks/use-store';
import { cn } from '@/lib/utils';
import { REVIEW_RATINGS, extractClozeAnswers, hasCloze, insertCloze, previewIntervalLabel, ratingLabel } from '@/lib/cards';
import { tr } from '@/lib/i18n';
import { formatDuration } from '@/lib/player';
import { transport, type Flashcard, type ReviewRating } from '@/lib/transport';
import { deleteWithUndo, pendingDeletes } from '@/lib/undo';

const nowSeconds = () => Math.floor(Date.now() / 1000);

function dueLabel(nextDue: number, now: number): string {
	const diff = nextDue - now;
	if (diff <= 0) return tr('Due now', 'Para revisar agora');
	const hours = Math.round(diff / 3600);
	if (hours < 24) return tr(`In ${Math.max(1, hours)} h`, `Em ${Math.max(1, hours)} h`);
	return tr(`In ${Math.round(diff / 86400)} days`, `Em ${Math.round(diff / 86400)} dias`);
}

/** The small status tag of a card in the lesson's list: amber when it is due, grey with the wait otherwise. */
function statusTag(card: Pick<Flashcard, 'nextDue' | 'suspended'>, now: number): { text: string; due: boolean } {
	if (card.suspended) return { text: tr('Suspended', 'Suspenso'), due: false };
	const diff = card.nextDue - now;
	if (diff <= 60) return { text: tr('Due', 'Devido'), due: true };
	const hours = Math.round(diff / 3600);
	if (hours < 24) return { text: tr(`In ${Math.max(1, hours)} h`, `Em ${Math.max(1, hours)} h`), due: false };
	const days = Math.round(diff / 86400);
	return { text: tr(`In ${days} d`, `Em ${days} d`), due: false };
}

function shouldShowBack(front: string, back: string): boolean {
	const trimmed = back.trim();
	if (!trimmed) return false;
	if (!hasCloze(front)) return true;
	const autoBack = extractClozeAnswers(front).map((item) => item.answer).join(' · ').trim();
	return trimmed !== autoBack;
}

type Draft = { cardId: string | null; cloze: boolean; front: string; back: string; /** undefined follows the player's time until the first keystroke pins it. */ locked: number | null | undefined; /** The text a saved card or a note gave the form: unchanged, it is not worth keeping. */ from?: string };
const blank: Draft = { cardId: null, cloze: false, front: '', back: '', locked: undefined };

const textOf = ({ front, back }: { front: string; back: string }) => `${front}\n${back}`;

/**
 * The lesson's card form. Text a new form would overwrite is put aside, so it can be brought back.
 * shortcut: one form is kept aside, make it a list if learners lose an older one.
 */
export function useCardDraft(mediaId: string) {
	const [form, setForm] = useDraft<Draft>(`card:${mediaId}`, blank);
	const [aside, setAside] = useDraft<Draft | null>(`card-aside:${mediaId}`, null);
	const replace = (next: Draft) => {
		if (textOf(form).trim() && textOf(form) !== form.from) setAside(form);
		else if (next === aside) setAside(null);
		setForm(next);
	};
	/** A note turned into a card: a note with blanks becomes the text, any other note the back. */
	const fromNote = (text: string, position: number | null) => {
		const cloze = hasCloze(text);
		const card = { front: cloze ? text : '', back: cloze ? '' : text };
		replace({ ...blank, ...card, cloze, locked: position, from: textOf(card) });
	};
	return { form, setForm, aside, replace, fromNote };
}

/**
 * The cards tab of a lesson: the card creator on top (front and back, or a blank to fill, with a live
 * preview), the lesson's own cards below with their due state, and a way into reviewing the due ones here.
 */
export function Flashcards({
	mediaId,
	courseId,
	currentTime = 0,
	cardSeed,
	onSeek
}: {
	mediaId: string;
	courseId?: string;
	currentTime?: number;
	/** The last note turned into a card; a new key leaves the review for the form. */
	cardSeed?: { key: number; back: string } | null;
	onSeek?: (seconds: number) => void;
}) {
	const client = useQueryClient();
	const key = ['flashcards', mediaId] as const;
	const cards = useQuery({ queryKey: key, queryFn: () => transport.listFlashcards(mediaId) });
	const [reviewing, setReviewing] = useState(false);
	const [revealed, setRevealed] = useState(false);
	const { form, setForm, aside, replace } = useCardDraft(mediaId);
	const hidden = useStore(pendingDeletes);
	const [clock, setClock] = useState(nowSeconds);
	const frontRef = useRef<HTMLTextAreaElement>(null);
	const [lastSeed, setLastSeed] = useState(cardSeed?.key ?? 0);
	if (cardSeed && cardSeed.key !== lastSeed) {
		setLastSeed(cardSeed.key);
		setReviewing(false);
	}
	const cardSeedKey = cardSeed?.key;
	useEffect(() => {
		if (cardSeedKey === undefined) return;
		const frame = requestAnimationFrame(() => {
			frontRef.current?.focus();
			frontRef.current?.scrollIntoView?.({ block: 'nearest' });
		});
		return () => cancelAnimationFrame(frame);
	}, [cardSeedKey]);
	useEffect(() => {
		const timer = setInterval(() => setClock(nowSeconds()), 10_000);
		return () => clearInterval(timer);
	}, []);

	const patch = (card: Flashcard) => {
		const upsert = (list: Flashcard[] = []) => (list.some((item) => item.cardId === card.cardId) ? list.map((item) => (item.cardId === card.cardId ? card : item)) : [...list, card]);
		client.setQueryData<Flashcard[]>(key, upsert);
		if (client.getQueryData(['flashcards', 'all'])) client.setQueryData<Flashcard[]>(['flashcards', 'all'], upsert);
		void client.invalidateQueries({ queryKey: ['flashcards', 'all'] });
		void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
	};
	const reviewBox = useRef<HTMLDivElement>(null);
	const showAnswerRef = useRef<HTMLButtonElement>(null);
	const wasInReview = useRef(false);
	const review = useMutation({
		mutationFn: ({ cardId, rating }: { cardId: string; rating: ReviewRating }) => transport.reviewFlashcard(cardId, rating),
		onSuccess: (card) => {
			patch(card);
			void client.invalidateQueries({ queryKey: ['flashcards', 'stats'] });
			void client.invalidateQueries({ queryKey: ['flashcard-reviews', card.cardId] });
			setRevealed(false);
			setClock(nowSeconds());
		}
	});
	const [message, setMessage] = useState('');
	const save = useMutation({
		mutationKey: ['save-card', mediaId],
		mutationFn: (input: { cardId: string | null; front: string; back: string; position: number | null }) => (input.cardId ? transport.updateFlashcard(input.cardId, input.front, input.back) : transport.createFlashcard(mediaId, input.front, input.back, input.position)),
		onSuccess: (card, variables) => {
			patch(card);
			setForm((draft) => {
				const [front, back] = [draft.front.trim(), draft.back.trim()];
				if (draft.cardId !== variables.cardId || !front.startsWith(variables.front)) return draft;
				// Text added while saving goes on as an edit of the card just saved.
				return front === variables.front && (!back || back === variables.back) ? blank : { ...draft, cardId: card.cardId };
			});
			const when = dueLabel(card.nextDue, nowSeconds());
			setMessage(variables.cardId
				? tr(`Card updated. Next review: ${when}.`, `Cartão atualizado. Próxima revisão: ${when}.`)
				: tr(`Card saved to this lesson's deck (and Review). Next review: ${when}.`, `Cartão salvo no baralho desta aula (e em Revisão). Próxima revisão: ${when}.`));
			requestAnimationFrame(() => frontRef.current?.focus());
		}
	});
	// Read from the client, so leaving and coming back while a save is under way does not send it twice.
	const saving = useIsMutating({ mutationKey: ['save-card', mediaId] }) > 0;
	const deleteCard = (card: Flashcard) => {
		const { cardId } = card;
		deleteWithUndo({
			ids: [cardId],
			text: tr('Card deleted', 'Cartão excluído'),
			failureText: tr('Could not delete the card. It is back in the list.', 'Não foi possível excluir o cartão. Ele voltou para a lista.'),
			commit: async (options) => {
				await (options?.unloading ? transport.deleteFlashcard(cardId, { keepalive: true }) : transport.deleteFlashcard(cardId));
				client.setQueryData<Flashcard[]>(key, (list = []) => list.filter((item) => item.cardId !== cardId));
				client.setQueryData<Flashcard[]>(['flashcards', 'all'], (list) => list?.filter((item) => item.cardId !== cardId));
				if (!card.suspended && card.nextDue <= Math.max(nowSeconds(), card.createdAt)) {
					client.setQueryData<number>(['flashcards', 'due'], (prev) => (prev === undefined ? prev : Math.max(0, prev - 1)));
				}
				void client.invalidateQueries({ queryKey: ['flashcards', 'all'] });
				void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
				void client.invalidateQueries({ queryKey: ['search'] });
			}
		});
		requestAnimationFrame(() => frontRef.current?.focus());
	};

	const all = (cards.data ?? []).filter((card) => !hidden.has(card.cardId));
	// The clock ticks every 10 s; a card made since the last tick is already due, without moving another card's clock.
	const due = all.filter((card) => !card.suspended && card.nextDue <= Math.max(clock, card.createdAt));
	const current = due[0] ?? null;
	const error = review.error?.message || save.error?.message;
	// A leftover review of a lesson whose due cards are all done goes back to the creator.
	const inReview = reviewing && Boolean(current || review.isPending);
	// Entry and the next card land on the action the learner can take; finishing the queue returns to the form.
	useEffect(() => {
		if (!inReview || revealed) return;
		const frame = requestAnimationFrame(() => showAnswerRef.current?.focus({ preventScroll: true }));
		return () => cancelAnimationFrame(frame);
	}, [inReview, revealed]);
	useEffect(() => {
		const was = wasInReview.current;
		wasInReview.current = inReview;
		if (!was || inReview || !reviewing) return;
		const frame = requestAnimationFrame(() => frontRef.current?.focus({ preventScroll: true }));
		return () => cancelAnimationFrame(frame);
	}, [inReview, reviewing]);

	const position = form.locked === undefined ? (onSeek ? Math.floor(currentTime) : null) : form.locked;
	const frontHasCloze = hasCloze(form.front);
	const resolvedBack = form.back.trim() || (frontHasCloze ? extractClozeAnswers(form.front).map((item) => item.answer).join(' · ').trim() : '');
	const canSave = Boolean(form.front.trim() && resolvedBack && !saving);

	const applyCloze = () => {
		const el = frontRef.current;
		const start = el ? el.selectionStart : form.front.length;
		const end = el ? el.selectionEnd : form.front.length;
		const next = insertCloze(form.front, start, end);
		setForm({ ...form, cloze: true, front: next.value, locked: form.locked ?? position });
		requestAnimationFrame(() => {
			frontRef.current?.focus();
			frontRef.current?.setSelectionRange(next.start, next.end);
		});
	};
	const edit = (card: Flashcard) => {
		setReviewing(false);
		if (form.cardId !== card.cardId) replace({ cardId: card.cardId, cloze: hasCloze(card.front), front: card.front, back: card.back, locked: card.positionSeconds, from: textOf(card) });
		requestAnimationFrame(() => frontRef.current?.focus());
	};
	const type = (patchValue: Partial<Draft>) => setForm({ ...form, locked: form.locked ?? position, ...patchValue });

	const submit = (event?: FormEvent) => {
		event?.preventDefault();
		if (canSave) save.mutate({ cardId: form.cardId, front: form.front.trim(), back: resolvedBack, position });
	};
	const reveal = () => {
		setRevealed(true);
		requestAnimationFrame(() => reviewBox.current?.focus({ preventScroll: true }));
	};
	const cardTypes = [[false, tr('Front and back', 'Frente e verso')], [true, tr('Cloze', 'Lacuna')]] as const;
	const onCardTypeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
		event.preventDefault();
		event.stopPropagation();
		const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
		const currentIndex = options.findIndex((option) => option === document.activeElement);
		if (currentIndex < 0) return;
		const nextIndex = event.key === 'Home' ? 0
			: event.key === 'End' ? options.length - 1
				: (currentIndex + (event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
		const next = cardTypes[nextIndex]?.[0];
		if (next === undefined) return;
		options[nextIndex].focus();
		setForm({ ...form, cloze: next });
	};
	// Shortcuts stay inside the panel so they never fight the player's.
	const onKeyDown = (event: KeyboardEvent) => {
		const typing = (event.target as HTMLElement).closest('textarea, input');
		if (!inReview && (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'c') { event.preventDefault(); applyCloze(); return; }
		if (!inReview && (event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); submit(); return; }
		if (!inReview && event.key === 'Escape' && typing) { event.preventDefault(); replace(blank); return; }
		if (!inReview || typing || !current || review.isPending) return;
		if (!revealed && event.key === 'Enter') { event.preventDefault(); reveal(); }
		else if (revealed && event.key === '1') { event.preventDefault(); review.mutate({ cardId: current.cardId, rating: 'again' }); }
		else if (revealed && event.key === '2') { event.preventDefault(); review.mutate({ cardId: current.cardId, rating: 'hard' }); }
		else if (revealed && event.key === '3') { event.preventDefault(); review.mutate({ cardId: current.cardId, rating: 'good' }); }
		else if (revealed && event.key === '4') { event.preventDefault(); review.mutate({ cardId: current.cardId, rating: 'easy' }); }
	};
	const field = 'w-full resize-none rounded-lg border border-input bg-card px-2.5 py-2 text-base leading-normal md:text-sm text-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';
	const caption = 'text-xs font-medium text-muted-foreground';

	return (
		// eslint-disable-next-line jsx-a11y/no-static-element-interactions -- keyboard shortcuts for the review controls inside
		<div className="space-y-4" onKeyDown={onKeyDown}>
			<p role="status" aria-live="polite" className="text-sm text-muted-foreground empty:hidden">{message}</p>
			{cards.isRefetchError && <QueryFailure message={cards.error.message} retry={() => void cards.refetch()} />}
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}

			{inReview ? (
				<section aria-label={tr('Review this lesson', 'Revisar esta aula')} className="space-y-3">
					<div className="flex min-h-11 items-center justify-between gap-3">
						<h2 className="text-sm font-semibold">{tr('Review', 'Revisar')}</h2>
						<p className="text-xs text-muted-foreground">{tr(`${due.length} due · ${all.length} total`, `${due.length} para revisar · ${all.length} no total`)}</p>
					</div>
					{current && (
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
								<Button ref={showAnswerRef} onClick={reveal} aria-keyshortcuts="Enter">{tr('Show answer', 'Mostrar resposta')}</Button>
							)}
						</div>
					)}
					<Button variant="outline" onClick={() => { setReviewing(false); setRevealed(false); requestAnimationFrame(() => frontRef.current?.focus({ preventScroll: true })); }}>{tr('Back to the card form', 'Voltar ao novo cartão')}</Button>
				</section>
			) : (
				<form onSubmit={submit} className="space-y-3" aria-label={form.cardId ? tr('Edit card', 'Editar cartão') : tr('New card', 'Novo cartão')}>
					{aside && (
						<div role="status" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg bg-[var(--sheet-soft)] py-1 pr-1 pl-3 text-xs">
							<span className="min-w-0 flex-1 truncate">{tr('Put aside:', 'Guardado:')} {aside.front.trim() || aside.back.trim()}</span>
							<Button type="button" variant="ghost" size="xs" className="underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current" onClick={() => { replace(aside); frontRef.current?.focus(); }}>{tr('Bring it back', 'Trazer de volta')}</Button>
						</div>
					)}
					<div role="radiogroup" aria-label={tr('Card type', 'Tipo de cartão')} tabIndex={-1} onKeyDown={onCardTypeKeyDown} className="flex w-fit gap-0.5 rounded-lg bg-[var(--segment)] p-0.5">
						{cardTypes.map(([cloze, label]) => (
							<button key={label} type="button" role="radio" aria-checked={form.cloze === cloze} tabIndex={form.cloze === cloze ? 0 : -1} onClick={() => setForm({ ...form, cloze })} className={cn('h-8 rounded-md px-3 text-xs font-medium focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none touch:h-11', form.cloze === cloze ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground')}>{label}</button>
						))}
					</div>
					<div className="space-y-1">
						<Label htmlFor="card-front" className={caption}>{form.cloze ? tr('Text', 'Texto') : tr('Front: question or concept', 'Frente: pergunta ou conceito')}</Label>
						<textarea ref={frontRef} id="card-front" rows={form.cloze ? 3 : 2} maxLength={4000} required value={form.front} onChange={(event) => type({ front: event.target.value })} className={field} />
					</div>
					{!form.cloze && (
						<div className="space-y-1">
							<Label htmlFor="card-back" className={caption}>{tr('Back: answer or explanation', 'Verso: resposta ou explicação')}</Label>
							<textarea id="card-back" rows={3} maxLength={4000} required={!frontHasCloze} value={form.back} onChange={(event) => type({ back: event.target.value })} className={field} />
						</div>
					)}
					{cardSeed && form.back === cardSeed.back && <p className="text-xs font-medium text-primary">{tr('Pre-filled from your note — add a recall question above.', 'Preenchido da sua nota — adicione a pergunta de revisão acima.')}</p>}
					<div className="flex flex-wrap items-center gap-2">
						{form.cloze && (
							<Button type="button" variant="outline" onClick={applyCloze} aria-keyshortcuts="Control+Shift+C" title={tr('Wrap selected text as a blank (Ctrl+Shift+C)', 'Transformar a seleção em lacuna (Ctrl+Shift+C)')}>
								{tr('Cloze', 'Lacuna')} <kbd aria-hidden="true" className="font-mono text-2xs text-muted-foreground touch:hidden">Ctrl ⇧ C</kbd>
							</Button>
						)}
						{position !== null && <span className="text-xs text-muted-foreground">{tr('linked to', 'ligado a')} <span className={timeChip}>{formatDuration(position)}</span></span>}
					</div>
					{form.front.trim() && (
						<div className="space-y-1.5">
							<p className={caption}>{tr('Preview · question and answer', 'Prévia · pergunta e resposta')}</p>
							<div className="grid grid-cols-2 gap-2">
								<div className="rounded-lg border border-[var(--study-rule)] bg-card p-2.5 text-xs leading-normal"><CardFace text={form.front} revealed={false} /></div>
								<div className="space-y-1.5 rounded-lg border border-[var(--study-rule)] bg-card p-2.5 text-xs leading-normal">
									<CardFace text={form.front} revealed />
									{shouldShowBack(form.front, resolvedBack) && <CardFace text={resolvedBack} revealed className="border-t border-[var(--study-rule)] pt-1.5 text-muted-foreground" />}
								</div>
							</div>
						</div>
					)}
					<p className="text-xs text-muted-foreground">{tr('Supports **bold**, `code`, and {{c1::cloze}}. Ctrl+Shift+C wraps a blank, Ctrl+Enter saves, Esc clears.', 'Aceita **negrito**, `código` e {{c1::lacuna}}. Ctrl+Shift+C cria lacuna, Ctrl+Enter salva, Esc limpa.')}</p>
					<div className="flex justify-end gap-2">
						<Button type="button" variant="outline" onClick={() => replace(blank)} disabled={!form.cardId && !form.front && !form.back}>{tr('Cancel', 'Cancelar')}</Button>
						<Button type="submit" disabled={!canSave}>{saving ? tr('Saving…', 'Salvando…') : form.cardId ? tr('Save card', 'Salvar cartão') : tr('Create card', 'Criar cartão')}</Button>
					</div>
				</form>
			)}

			{cards.isPending ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('Loading cards…', 'Carregando cartões…')}</p>
			) : cards.isError && !cards.data ? (
				<QueryFailure message={cards.error.message} retry={() => void cards.refetch()} />
			) : (
				<section aria-label={tr('In this lesson', 'Nesta aula')} className="space-y-2 border-t border-[var(--study-rule)] pt-3">
					<div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1">
						<h2 className={caption}>{tr('In this lesson', 'Nesta aula')} <span className="tabular-nums">{all.length}</span></h2>
						<div className="ml-auto flex flex-wrap items-center gap-x-3">
							{due.length > 0 && !inReview && <Button variant="ghost" size="sm" className="px-2 text-xs underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current" onClick={() => { setReviewing(true); setRevealed(false); }}>{tr(`Review ${due.length} due`, `Revisar ${due.length} devido${due.length === 1 ? '' : 's'}`)}</Button>}
							{courseId && all.length > 0 && (
								<Link to={`/review?course=${encodeURIComponent(courseId)}`} className="inline-flex min-h-11 items-center gap-1 text-xs font-medium text-muted-foreground underline decoration-[var(--border-strong)] underline-offset-4 hover:text-foreground">
									{tr('Open deck in Review', 'Abrir baralho em Revisão')}<ArrowUpRight className="size-3.5" aria-hidden="true" />
								</Link>
							)}
						</div>
					</div>
					{all.length === 0 ? (
						<p className="text-sm text-muted-foreground">{tr('No cards yet. Turn a key idea into a question.', 'Ainda não há cartões. Transforme uma ideia-chave em pergunta.')}</p>
					) : (
						<ul className="divide-y divide-[var(--study-rule)]">
							{all.map((card) => {
								const tag = statusTag(card, Math.max(clock, card.createdAt));
								return (
									<li key={card.cardId} className="flex items-start gap-1 py-1.5">
										<span className={cn('mt-3 shrink-0 rounded-[5px] px-1.5 py-px text-2xs font-medium', tag.due ? 'bg-due-soft text-due-text' : 'bg-[var(--panel)] text-secondary-foreground')}>{tag.text}</span>
										<div className="min-w-0 flex-1 space-y-0.5 px-1.5 py-2.5">
											<CardFace text={card.front} revealed={false} className="text-xs" />
											{card.positionSeconds !== null && (
												onSeek ? (
													<button type="button" onClick={() => onSeek(card.positionSeconds!)} className="inline-flex min-h-8 items-center rounded-md hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none touch:min-h-11" aria-label={tr(`Play from ${formatDuration(card.positionSeconds)}`, `Reproduzir de ${formatDuration(card.positionSeconds)}`)}>
														<span className={timeChip}>{formatDuration(card.positionSeconds)}</span>
													</button>
												) : <span className="block text-xs text-muted-foreground">{`${tr('At', 'Em')} ${formatDuration(card.positionSeconds)}`}</span>
											)}
										</div>
										<Button variant="ghost" size="icon" className="text-muted-foreground" onClick={() => edit(card)} aria-label={tr(`Edit card: ${card.front}`, `Editar cartão: ${card.front}`)}><Pencil /></Button>
										<Button variant="ghost" size="icon" className="-mr-2 text-muted-foreground" onClick={() => deleteCard(card)} aria-label={tr(`Delete card: ${card.front}`, `Excluir cartão: ${card.front}`)}><Trash2 /></Button>
									</li>
								);
							})}
						</ul>
					)}
				</section>
			)}
		</div>
	);
}
