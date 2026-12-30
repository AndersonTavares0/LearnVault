// Client of the AI study help routes (docs/reference/api.md). Imported only by the lazy AI panel.
import { tr } from './i18n';
import { accountFetch, credentialsChangeMessage, CREDENTIALS_CHANGE_CODE } from './transport';

export type AiTurn = { role: 'user' | 'assistant'; content: string };
export type AiCard = { front: string; back: string };

/** A stable code of the server, translated by `aiErrorMessage` when it is shown. */
export class AiError extends Error {
	constructor(readonly code: string) {
		super(code);
	}
}

export function aiErrorMessage(error: unknown): string {
	const unreadable = tr('The AI service could not answer. Try again, or ask the administrator to check it.', 'O serviço de IA não conseguiu responder. Tente de novo ou peça ao administrador para verificá-lo.');
	if (error instanceof SyntaxError) return unreadable;
	// The body of an answer that was already coming stopped arriving.
	if (error instanceof TypeError || (error instanceof AiError && error.code === 'ai_stream_cut')) return tr('The connection was lost before the answer finished.', 'A conexão caiu antes de a resposta terminar.');
	if (!(error instanceof AiError)) return error instanceof Error ? error.message : unreadable;
	switch (error.code) {
		case 'ai_request_in_progress': return tr('Another AI request from your account is still running, perhaps in another tab. Try again when it ends.', 'Outro pedido de IA da sua conta ainda está em andamento, talvez em outra aba. Tente de novo quando ele terminar.');
		case 'ai_busy':
		case 'http_503': return tr('The assistant is busy with other requests. Try again in a moment.', 'O assistente está ocupado com outros pedidos. Tente de novo em instantes.');
		case 'ai_upstream_timeout': return tr('The AI service took too long to answer. Try again.', 'O serviço de IA demorou demais para responder. Tente de novo.');
		case 'no_transcript': return tr('This lesson has no transcript to ask about.', 'Esta aula não tem transcrição para consultar.');
		case 'ai_forbidden': return tr('Your account is not allowed to use AI. Ask an administrator.', 'Sua conta não tem permissão para usar IA. Fale com um administrador.');
		case 'ai_not_configured': return tr('AI is no longer set up on this server.', 'A IA não está mais configurada neste servidor.');
		case 'media_not_found': return tr('This lesson is no longer available to your account.', 'Esta aula não está mais disponível para sua conta.');
		case 'ai_response_too_large': return tr('The answer was too long and was stopped. Ask for something shorter.', 'A resposta ficou longa demais e foi interrompida. Peça algo mais curto.');
		case 'ai_invalid_response': return tr('The AI service did not return usable flashcards. Try again.', 'O serviço de IA não devolveu cartões utilizáveis. Tente de novo.');
		case 'invalid_ai_request':
		case 'payload_too_large': return tr('That question could not be sent. Shorten it and try again.', 'Não foi possível enviar essa pergunta. Encurte e tente de novo.');
		case 'csrf_failed': return tr('The request was refused because it came from another site. Reload the page and try again.', 'A solicitação foi recusada porque veio de outro site. Recarregue a página e tente de novo.');
		case CREDENTIALS_CHANGE_CODE: return credentialsChangeMessage();
		default: return unreadable;
	}
}

/**
 * Links, images, HTML and references of model output, written so they stay text wherever the card or note
 * is read later: a saved note renders links, and an exported one may be opened by a viewer that loads images.
 */
export const defang = (text: string) => text
	.replace(/<(?=[A-Za-z/!?])/g, '< ')
	.replace(/\]\s*\(/g, '] (')
	.replace(/\]\[/g, '] [')
	.replace(/\]:/g, '] :');

/** A `[mm:ss]` citation, minutes running past 59. */
export const CITATION = /\[(\d{1,4}):([0-5]\d)\]/g;

/** The first cited moment that exists in a lesson of `duration` seconds. */
export function citedSecond(answer: string, duration: number): number | null {
	for (const [, minutes, seconds] of answer.matchAll(CITATION)) {
		const at = Number(minutes) * 60 + Number(seconds);
		if (duration > 0 && at <= duration) return at;
	}
	return null;
}

/** At most `length` UTF-16 units without splitting a character: the server refuses half of one. */
export const clip = (text: string, length: number) => text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '');

/** The newest turns that fit what the server keeps (12 turns, 8000 characters), so the body stays small. */
export function historyFor(exchanges: { question: string; answer: string }[]): AiTurn[] {
	const turns: AiTurn[] = [];
	let room = 8000;
	for (const { question, answer } of [...exchanges].reverse()) {
		const reply = clip(answer, 4000);
		room -= question.length + reply.length;
		if (room < 0 || turns.length >= 12) break;
		turns.unshift({ role: 'user', content: question }, { role: 'assistant', content: reply });
	}
	return turns;
}

async function refusal(response: Response): Promise<AiError> {
	const body = await response.json().catch(() => null) as { error?: unknown } | null;
	return new AiError(typeof body?.error === 'string' ? body.error : `http_${response.status}`);
}

const post = async (path: string, body: unknown, signal: AbortSignal) => {
	const response = await accountFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
	if (!response.ok) throw await refusal(response);
	return response;
};

/** Whether the lesson has a transcript to ask about. */
export async function aiTranscript(mediaId: string): Promise<boolean> {
	const response = await accountFetch(`/api/ai?media_id=${encodeURIComponent(mediaId)}`);
	if (!response.ok) throw new Error(aiErrorMessage(await refusal(response)));
	const { available, transcript } = (await response.json()) as { available?: unknown; transcript?: unknown };
	// The permission can be withdrawn while the lesson is open, and then the server says nothing of the transcript.
	if (available !== true) throw new Error(aiErrorMessage(new AiError('ai_forbidden')));
	return transcript === true;
}

export type AskInput = { mediaId: string; question: string; position: number; history: AiTurn[] };

/** Streams an answer into `onText`. Resolves when the server says it is done; aborting `signal` cancels it upstream. */
export async function askAi({ mediaId, question, position, history }: AskInput, onText: (text: string) => void, signal: AbortSignal): Promise<{ truncated: boolean }> {
	const response = await post('/api/ai/ask', { media_id: mediaId, question, position_seconds: position, history }, signal);
	const reader = response.body!.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	try {
		for (;;) {
			const { value, done } = await reader.read();
			buffer += decoder.decode(value, { stream: !done });
			const lines = buffer.split('\n');
			buffer = lines.pop()!;
			// One update per chunk read, so a slow page takes more text at a time instead of falling behind.
			let text = '';
			for (const line of lines) {
				if (!line.startsWith('data:')) continue;
				const event = JSON.parse(line.slice(5)) as { type?: string; text?: string; truncated?: boolean; error?: string };
				if (event.type === 'delta') text += event.text ?? '';
				else {
					if (text) onText(text);
					if (event.type === 'done') return { truncated: event.truncated === true };
					throw new AiError(event.error ?? 'ai_upstream_failed');
				}
			}
			if (text) onText(text);
			if (done) throw new AiError('ai_stream_cut');
		}
	} finally {
		void reader.cancel().catch(() => undefined);
	}
}

export async function suggestCards(mediaId: string, position: number, signal: AbortSignal): Promise<AiCard[]> {
	const response = await post('/api/ai/flashcards', { media_id: mediaId, position_seconds: position }, signal);
	const { cards } = (await response.json()) as { cards?: unknown };
	const usable = (Array.isArray(cards) ? cards : [])
		.filter((card): card is AiCard => typeof (card as AiCard)?.front === 'string' && typeof (card as AiCard)?.back === 'string')
		.slice(0, 5)
		.map((card) => ({ front: defang(card.front), back: defang(card.back) }));
	if (usable.length === 0) throw new AiError('ai_invalid_response');
	return usable;
}
