import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDelete } from '@/components/confirm-delete';
import { Label } from '@/components/ui/label';
import { REVIEW_RATINGS, previewIntervalLabel, ratingLabel } from '@/lib/cards';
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

/** Spaced-repetition cards for one lesson: add a card, review what is due, and the full deck below. */
export function Flashcards({ mediaId, currentTime = 0, addRequest = 0, cardSeed }: { mediaId: string; currentTime?: number; addRequest?: number; cardSeed?: { key: number; back: string; position: number | null } | null }) {
	const client = useQueryClient();
	const key = ['flashcards', mediaId] as const;
	const cards = useQuery({ queryKey: key, queryFn: () => transport.listFlashcards(mediaId) });
	const [deck, setDeck] = useState(false);
	const [revealed, setRevealed] = useState(false);
	const [form, setForm] = useState<{ cardId: string | null; front: string; back: string; position: number | null } | null>(null);
	const [deleting, setDeleting] = useState<Flashcard | null>(null);
	const [now, setNow] = useState(nowSeconds);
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
	const error = cards.error?.message || review.error?.message || save.error?.message || remove.error?.message;

	const submit = (event?: FormEvent) => {
		event?.preventDefault();
		if (form && form.front.trim() && form.back.trim() && !save.isPending) save.mutate({ cardId: form.cardId, front: form.front.trim(), back: form.back.trim(), position: form.position });
	};
	// Shortcuts stay inside the panel so they never fight the player's.
	const onKeyDown = (event: KeyboardEvent) => {
		const typing = (event.target as HTMLElement).closest('textarea, input');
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
			{!form && <Button className="max-sm:w-full" onClick={() => setForm({ cardId: null, front: '', back: '', position: Math.floor(currentTime) })}><Plus />{tr('New card', 'Novo cartão')}</Button>}
			<p role="status" aria-live="polite" className="text-sm text-muted-foreground empty:hidden">{message}</p>
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}

			{form && (
				<form onSubmit={submit} className="space-y-3 border-y border-[var(--study-rule)] py-4" aria-label={form.cardId ? tr('Edit card', 'Editar cartão') : tr('New card', 'Novo cartão')}>
					<div className="space-y-2">
						<Label htmlFor="card-front">{tr('Front: question or concept', 'Frente: pergunta ou conceito')}</Label>
						{/* eslint-disable-next-line jsx-a11y/no-autofocus -- the form opens on request */}
						<textarea id="card-front" autoFocus rows={2} maxLength={4000} required value={form.front} onChange={(event) => setForm({ ...form, front: event.target.value })} className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm leading-relaxed" />
					</div>
					<div className="space-y-2">
						<Label htmlFor="card-back">{tr('Back: answer or explanation', 'Verso: resposta ou explicação')}</Label>
						<textarea id="card-back" rows={3} maxLength={4000} required value={form.back} onChange={(event) => setForm({ ...form, back: event.target.value })} className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm leading-relaxed" />
					</div>
					{cardSeed && form.back === cardSeed.back && <p className="text-xs font-medium text-primary">{tr('Pre-filled from your note — add a recall question above.', 'Preenchido da sua nota — adicione a pergunta de revisão acima.')}</p>}
					{form.position !== null && <p className="text-xs text-muted-foreground">{tr(`Linked to this lesson at ${formatDuration(form.position)}.`, `Vinculado a esta aula em ${formatDuration(form.position)}.`)}</p>}
					<p className="text-xs text-muted-foreground">{tr('Ctrl+Enter saves, Esc cancels.', 'Ctrl+Enter salva, Esc cancela.')}</p>
					<div className="flex justify-end gap-2">
						<Button type="button" variant="ghost" onClick={() => setForm(null)}>{tr('Cancel', 'Cancelar')}</Button>
						<Button type="submit" disabled={save.isPending || !form.front.trim() || !form.back.trim()}>{save.isPending ? tr('Saving…', 'Salvando…') : tr('Save card', 'Salvar cartão')}</Button>
					</div>
				</form>
			)}

			{cards.isPending ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('Loading cards…', 'Carregando cartões…')}</p>
			) : (
				<>
					<div className="flex min-h-11 items-center justify-between gap-3 border-t border-[var(--study-rule)] pt-2">
						<h2 className="text-sm font-semibold">{tr('Review', 'Revisar')}</h2>
						<p className="text-xs text-muted-foreground tabular-nums">{tr(`${due.length} due · ${all.length} total`, `${due.length} para revisar · ${all.length} no total`)}</p>
					</div>
					{current ? (
						<div ref={reviewBox} tabIndex={-1} className="space-y-4 py-2 outline-none" aria-live="polite">
							<p className="text-base font-medium whitespace-pre-wrap [overflow-wrap:anywhere]">{current.front}</p>
							{revealed ? (
								<>
									<p className="border-t border-[var(--study-rule)] pt-4 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{current.back}</p>
									<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
										{REVIEW_RATINGS.map((rating, index) => (
											<Button
												key={rating}
												variant={rating === 'good' ? 'default' : 'outline'}
												className="h-auto flex-col gap-0.5 py-2"
												onClick={() => review.mutate({ cardId: current.cardId, rating })}
												disabled={review.isPending}
												aria-keyshortcuts={String(index + 1)}
											>
												<span>{ratingLabel(rating)} ({index + 1})</span>
												<span className="text-[11px] font-normal opacity-80">{previewIntervalLabel(current.intervalDays, rating)}</span>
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
											<p className="text-sm font-medium whitespace-pre-wrap [overflow-wrap:anywhere]">{card.front}</p>
											<p className="text-sm text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">{card.back}</p>
											<p className="text-xs text-muted-foreground">{card.positionSeconds === null ? '' : `${tr('At', 'Em')} ${formatDuration(card.positionSeconds)} · `}{dueLabel(card.nextDue, now)}</p>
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
