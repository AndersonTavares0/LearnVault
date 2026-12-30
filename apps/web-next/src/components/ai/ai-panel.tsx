import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Markdown } from '@/components/markdown';
import { timeChip } from '@/components/player/player-panel';
import { QueryFailure } from '@/components/query-failure';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { useLocale } from '@/hooks/use-locale';
import { aiErrorMessage, aiTranscript, askAi, CITATION, citedSecond, clip, defang, historyFor, suggestCards, type AiCard } from '@/lib/ai';
import { tr } from '@/lib/i18n';
import { plainTextMarkdown } from '@/lib/markdown';
import { formatDuration } from '@/lib/player';
import { transport } from '@/lib/transport';

export type AiPanelProps = {
	mediaId: string;
	/** Where the server sends lesson text. */
	host: string;
	currentTime: number;
	/** Length of the lesson in seconds, 0 while unknown: only moments inside it can be played. */
	duration: number;
	onSeek: (seconds: number) => void;
};

type Exchange = {
	id: number;
	question: string;
	answer: string;
	position: number;
	state: 'streaming' | 'done' | 'stopped' | 'error';
	error?: unknown;
	truncated?: boolean;
	note?: { state: 'saving' } | { state: 'saved'; at: number } | { state: 'failed'; error: unknown };
};
type Suggestion = AiCard & { approved: boolean; saved: boolean };

const field = 'w-full resize-y rounded-lg border border-input bg-card px-2.5 py-2 text-base leading-normal text-foreground read-only:bg-muted md:text-sm focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';
const caption = 'text-xs font-medium text-muted-foreground';
const muted = 'text-xs leading-relaxed text-muted-foreground';
/** A button that stays focusable while it has nothing to do, so the keyboard is never dropped. */
const resting = 'data-disabled:opacity-50';

/** Study help over the open lesson's transcript. Nothing here outlives the lesson. */
export function AiPanel(props: AiPanelProps) {
	useLocale();
	const transcript = useQuery({ queryKey: ['ai-transcript', props.mediaId], queryFn: () => aiTranscript(props.mediaId), refetchOnReconnect: false });
	if (transcript.data === false) {
		return (
			<p className="text-sm leading-relaxed text-muted-foreground">
				{tr('This lesson has no transcript, so there is nothing to ask about. Add a .vtt or .srt subtitle file next to the video, then refresh the library.', 'Esta aula não tem transcrição, então não há o que perguntar. Coloque um arquivo de legenda .vtt ou .srt junto do vídeo e atualize a biblioteca.')}
			</p>
		);
	}
	if (transcript.data === undefined) {
		return transcript.isError
			? <QueryFailure message={transcript.error.message} retry={() => void transcript.refetch()} />
			: <p role="status" className="text-sm text-muted-foreground">{tr('Loading…', 'Carregando…')}</p>;
	}
	return <Conversation {...props} />;
}

function Conversation({ mediaId, host, currentTime, duration, onSeek }: AiPanelProps) {
	const client = useQueryClient();
	const [exchanges, setExchanges] = useState<Exchange[]>([]);
	const [question, setQuestion] = useState('');
	const [announcement, setAnnouncement] = useState('');
	const [suggesting, setSuggesting] = useState(false);
	const [suggestError, setSuggestError] = useState<unknown>(null);
	const [cards, setCards] = useState<Suggestion[]>([]);
	const [saving, setSaving] = useState(false);
	const [saveFailure, setSaveFailure] = useState<{ error: unknown; saved: number; total: number } | null>(null);
	const running = useRef<AbortController | null>(null);
	const input = useRef<HTMLTextAreaElement>(null);
	const lastId = useRef(0);
	// Leaving the lesson (or changing it, which remounts this) cancels what the server is still doing.
	useEffect(() => () => running.current?.abort(), []);

	const active = suggesting || exchanges.some((item) => item.state === 'streaming');
	const busy = active || saving;
	const patch = (id: number, change: Partial<Exchange>) => setExchanges((list) => list.map((item) => (item.id === id ? { ...item, ...change } : item)));
	const focusInput = () => input.current?.focus();

	const ask = async (text: string, replaces?: number) => {
		if (running.current) return;
		const controller = new AbortController();
		running.current = controller;
		const id = ++lastId.current;
		const position = Math.floor(currentTime);
		const history = historyFor(exchanges.filter((item) => item.id !== replaces && item.answer && item.state !== 'error'));
		setExchanges((list) => [...list.filter((item) => item.id !== replaces), { id, question: text, answer: '', position, state: 'streaming' }]);
		setAnnouncement(tr('Answering…', 'Respondendo…'));
		let answer = '';
		try {
			const { truncated } = await askAi({ mediaId, question: text, position, history }, (chunk) => { answer += chunk; patch(id, { answer }); }, controller.signal);
			patch(id, { state: 'done', truncated });
			setAnnouncement(`${tr('Answer', 'Resposta')}: ${plainTextMarkdown(answer)}`);
		} catch (error) {
			patch(id, controller.signal.aborted ? { state: 'stopped' } : { state: 'error', error });
			// A failure is announced by its own alert.
			setAnnouncement(controller.signal.aborted ? tr('Answer stopped.', 'Resposta interrompida.') : '');
		} finally {
			running.current = null;
		}
	};
	const suggest = async () => {
		if (running.current || saving) return;
		const controller = new AbortController();
		running.current = controller;
		setSuggesting(true);
		setSuggestError(null);
		setSaveFailure(null);
		setAnnouncement(tr('Writing flashcards…', 'Criando cartões…'));
		try {
			const found = await suggestCards(mediaId, Math.floor(currentTime), controller.signal);
			setCards(found.map((card) => ({ ...card, approved: false, saved: false })));
			setAnnouncement(tr(`Suggested cards: ${found.length}. None is saved until you approve it.`, `Cartões sugeridos: ${found.length}. Nenhum é salvo sem a sua aprovação.`));
		} catch (error) {
			if (!controller.signal.aborted) setSuggestError(error);
			setAnnouncement(controller.signal.aborted ? tr('Stopped.', 'Interrompido.') : '');
		} finally {
			running.current = null;
			setSuggesting(false);
		}
	};
	const stop = () => {
		running.current?.abort();
		focusInput();
	};
	const submit = (event?: FormEvent) => {
		event?.preventDefault();
		const text = question.trim();
		focusInput();
		if (!text || running.current || saving) return;
		setQuestion('');
		void ask(text);
	};
	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
		event.preventDefault();
		submit();
	};

	const saveNote = async (item: Exchange) => {
		if (item.note && item.note.state !== 'failed') return;
		const at = Math.max(0, Math.min(86_400, citedSecond(item.answer, duration) ?? item.position));
		const quoted = defang(item.question).replace(/\s*\n\s*/g, ' ');
		const content = clip(`> ${quoted}\n\n${defang(item.answer)}`, 10_000);
		patch(item.id, { note: { state: 'saving' } });
		try {
			// A failed POST may have written the note; a retry checks first instead of creating a duplicate.
			const alreadySaved = item.note?.state === 'failed' && (await transport.listNotes(mediaId)).some((note) => note.positionSeconds === at && note.content === content);
			if (!alreadySaved) await transport.createNote(mediaId, at, content);
			patch(item.id, { note: { state: 'saved', at } });
			setAnnouncement(tr(`Saved to notes at ${formatDuration(at)}.`, `Salvo nas notas em ${formatDuration(at)}.`));
			await Promise.all([client.invalidateQueries({ queryKey: ['notes'] }), client.invalidateQueries({ queryKey: ['search'] })]);
		} catch (error) {
			patch(item.id, { note: { state: 'failed', error } });
		}
	};

	const approved = cards.flatMap((card, index) => (card.approved && !card.saved && card.front.trim() && card.back.trim() ? [{ index, front: card.front.trim(), back: card.back.trim() }] : []));
	const changeCard = (index: number, change: Partial<Suggestion>) => setCards((list) => list.map((card, at) => (at === index ? { ...card, ...change } : card)));
	const saveCards = async () => {
		if (saving || approved.length === 0) return;
		setSaving(true);
		setSaveFailure(null);
		let saved = 0;
		try {
			// A save answered with an error may have been written all the same: what exists is never created again.
			const existing = await transport.listFlashcards(mediaId);
			const known = new Set(existing.map((card) => `${card.front}\u0000${card.back}`));
			for (const { index, front, back } of approved) {
				const key = `${front}\u0000${back}`;
				if (!known.has(key)) {
					await transport.createFlashcard(mediaId, front, back, null);
					known.add(key);
				}
				saved += 1;
				changeCard(index, { saved: true });
			}
			setAnnouncement(tr(`Cards saved: ${saved}.`, `Cartões salvos: ${saved}.`));
		} catch (error) {
			setSaveFailure({ error, saved, total: approved.length });
		} finally {
			setSaving(false);
			void client.invalidateQueries({ queryKey: ['flashcards'] });
			void client.invalidateQueries({ queryKey: ['search'] });
		}
	};

	/** `[mm:ss]` becomes a way to play that moment, only when the lesson has it. */
	const cite = (text: string): ReactNode => {
		const parts: ReactNode[] = [];
		let done = 0;
		for (const match of text.matchAll(CITATION)) {
			const at = Number(match[1]) * 60 + Number(match[2]);
			if (!(duration > 0 && at <= duration)) continue;
			parts.push(
				text.slice(done, match.index),
				// The pseudo-element widens the target to 44px without opening up the line of text.
				<button key={match.index} type="button" onClick={() => onSeek(at)} aria-label={tr(`Play from ${formatDuration(at)}`, `Reproduzir de ${formatDuration(at)}`)} className="relative inline-flex rounded-md align-middle after:absolute after:-inset-2.5 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
					<span className={timeChip}>{formatDuration(at)}</span>
				</button>
			);
			done = match.index + match[0].length;
		}
		return done === 0 ? text : [...parts, text.slice(done)];
	};

	const starters = [
		tr('What are the main points of this part?', 'Quais são os pontos principais deste trecho?'),
		tr('Explain this part in simpler words.', 'Explique este trecho com palavras mais simples.'),
		tr('Give me an example of what was just said.', 'Dê um exemplo do que acabou de ser dito.')
	];
	const newest = exchanges.at(-1)?.id;

	return (
		<div className="space-y-4">
			<p className={muted}>
				{tr('Your questions and parts of this lesson’s transcript are sent to', 'Suas perguntas e trechos da transcrição desta aula são enviados para')}{' '}
				<strong className="font-medium text-foreground [overflow-wrap:anywhere]">{host}</strong>.{' '}
				{tr('This conversation is not saved.', 'Esta conversa não é salva.')}
			</p>
			<p role="status" className="sr-only">{announcement}</p>

			<form onSubmit={submit} className="space-y-2">
				<Label htmlFor="ai-question" className={caption}>{tr('Ask about this lesson', 'Pergunte sobre esta aula')}</Label>
				<textarea ref={input} id="ai-question" rows={2} maxLength={2000} value={question} onChange={(event) => setQuestion(event.target.value)} onKeyDown={onKeyDown} aria-describedby="ai-question-help" className={field} />
				<span id="ai-question-help" className="sr-only">{tr('Enter sends. Shift+Enter starts a new line.', 'Enter envia. Shift+Enter quebra a linha.')}</span>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<Button type="button" variant="outline" size="sm" disabled={busy} focusableWhenDisabled className={resting} onClick={() => void suggest()}>{tr('Suggest flashcards', 'Sugerir cartões')}</Button>
					{/* Separate keys: a reused button would turn into "Ask" in the middle of the click on "Stop" and send the form. */}
					{active
						? <Button key="stop" type="button" variant="outline" onClick={stop}>{tr('Stop', 'Parar')}</Button>
						: <Button key="ask" type="submit" disabled={saving || !question.trim()}>{tr('Ask', 'Perguntar')}</Button>}
				</div>
			</form>

			{exchanges.length === 0 && cards.length === 0 && !busy && (
				<div role="group" aria-label={tr('Suggested questions', 'Perguntas sugeridas')} className="flex flex-wrap gap-2">
					{starters.map((starter) => (
						<Button key={starter} type="button" variant="outline" size="sm" className="h-auto min-h-9 shrink py-1.5 text-left whitespace-normal touch:h-auto touch:min-h-11" onClick={() => { focusInput(); void ask(starter); }}>{starter}</Button>
					))}
				</div>
			)}

			{suggesting && <p className={muted}>{tr('Writing flashcards…', 'Criando cartões…')}</p>}
			{suggestError !== null && (
				<div className="space-y-2">
					<p role="alert" className="text-sm text-destructive">{aiErrorMessage(suggestError)}</p>
					<Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { focusInput(); void suggest(); }}>{tr('Try again', 'Tentar de novo')}</Button>
				</div>
			)}

			{cards.length > 0 && (
				<section aria-labelledby="ai-cards" className="space-y-3 border-t border-[var(--study-rule)] pt-3">
					<div className="space-y-1">
						<h2 id="ai-cards" className="text-sm font-semibold">{tr('Suggested cards', 'Cartões sugeridos')}</h2>
						<p className={muted}>{tr('Edit them, tick the ones to keep and save. Nothing is saved before that.', 'Edite, marque os que quer manter e salve. Nada é salvo antes disso.')}</p>
					</div>
					<ol className="space-y-3">
						{cards.map((card, index) => (
							<li key={index} className="space-y-2 rounded-lg border border-[var(--study-rule)] p-3">
								<label className="flex min-h-11 items-center gap-3 text-sm font-medium">
									<input type="checkbox" className="size-5 shrink-0 accent-[var(--primary)]" checked={card.approved} disabled={card.saved || saving} onChange={(event) => changeCard(index, { approved: event.target.checked })} />
									{card.saved ? tr(`Card ${index + 1} saved`, `Cartão ${index + 1} salvo`) : tr(`Keep card ${index + 1}`, `Manter o cartão ${index + 1}`)}
								</label>
								<div className="space-y-1">
									<Label htmlFor={`ai-front-${index}`} className={caption}>{tr(`Front of card ${index + 1}`, `Frente do cartão ${index + 1}`)}</Label>
									<textarea id={`ai-front-${index}`} rows={2} maxLength={4000} readOnly={card.saved || saving} value={card.front} onChange={(event) => changeCard(index, { front: event.target.value })} className={field} />
								</div>
								<div className="space-y-1">
									<Label htmlFor={`ai-back-${index}`} className={caption}>{tr(`Back of card ${index + 1}`, `Verso do cartão ${index + 1}`)}</Label>
									<textarea id={`ai-back-${index}`} rows={3} maxLength={4000} readOnly={card.saved || saving} value={card.back} onChange={(event) => changeCard(index, { back: event.target.value })} className={field} />
								</div>
							</li>
						))}
					</ol>
					{saveFailure && (
						<p role="alert" className="text-sm text-destructive">
							{tr(`Saved ${saveFailure.saved} of ${saveFailure.total}.`, `Salvos ${saveFailure.saved} de ${saveFailure.total}.`)} {aiErrorMessage(saveFailure.error)} {tr('Saving again sends only the rest.', 'Salvar de novo envia só o que falta.')}
						</p>
					)}
					<div className="flex flex-wrap justify-end gap-2">
						<Button type="button" variant="ghost" disabled={saving} onClick={() => { setCards([]); setSaveFailure(null); focusInput(); }}>{tr('Dismiss', 'Dispensar')}</Button>
						<Button type="button" variant="outline" disabled={saving || approved.length === 0} focusableWhenDisabled className={resting} onClick={() => void saveCards()}>
							{saving ? tr('Saving…', 'Salvando…') : tr(`Save approved (${approved.length})`, `Salvar aprovados (${approved.length})`)}
						</Button>
					</div>
				</section>
			)}

			{exchanges.length > 0 && (
				// Newest first, right under the field, so an answer arrives in view without scrolling the page.
				<ol aria-label={tr('Conversation, newest first', 'Conversa, mais recente primeiro')} className="divide-y divide-[var(--study-rule)] border-t border-[var(--study-rule)]">
					{[...exchanges].reverse().map((item) => (
						<li key={item.id} className="space-y-2 py-3">
							<p className="text-sm font-semibold whitespace-pre-wrap [overflow-wrap:anywhere]"><span className="sr-only">{tr('You asked:', 'Você perguntou:')} </span>{item.question}</p>
							{item.answer && <Markdown text={item.answer} untrustedText={cite} className="text-sm leading-relaxed" />}
							{item.state === 'streaming' && <p className={muted}>{tr('Answering…', 'Respondendo…')}</p>}
							{item.state === 'stopped' && <p className={muted}>{tr('Stopped before the end.', 'Interrompida antes do fim.')}</p>}
							{item.truncated && <p className={muted}>{tr('The model reached its length limit, so the answer is cut short.', 'O modelo atingiu o limite de tamanho, então a resposta está incompleta.')}</p>}
							{item.state === 'error' && (
								<div className="space-y-2">
									<p role="alert" className="text-sm text-destructive">{aiErrorMessage(item.error)}</p>
									{item.id === newest && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { focusInput(); void ask(item.question, item.id); }}>{tr('Try again', 'Tentar de novo')}</Button>}
								</div>
							)}
							{item.answer && (item.state === 'done' || item.state === 'stopped') && (
								<div className="space-y-1">
									{item.note?.state === 'failed' && <p role="alert" className="text-sm text-destructive">{aiErrorMessage(item.note.error)}</p>}
									<Button type="button" variant="ghost" size="sm" disabled={item.note !== undefined && item.note.state !== 'failed'} focusableWhenDisabled className="-ml-3 underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current data-disabled:no-underline data-disabled:opacity-70" onClick={() => void saveNote(item)}>
										{item.note?.state === 'saving' ? tr('Saving…', 'Salvando…')
											: item.note?.state === 'saved' ? tr(`Saved to notes at ${formatDuration(item.note.at)}`, `Salvo nas notas em ${formatDuration(item.note.at)}`)
												: tr('Save as note', 'Salvar como nota')}
									</Button>
								</div>
							)}
						</li>
					))}
				</ol>
			)}
		</div>
	);
}
