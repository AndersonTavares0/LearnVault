// Client of the on-demand transcription routes (docs/reference/api.md).
import { tr } from './i18n';
import { subtitleFormat } from './player';
import { accountFetch, type FileEntry, type Lesson } from './transport';

export type Transcription = {
	/** Set up on the server, and this account may ask. */
	available: boolean;
	canGenerate: boolean;
	languages: string[];
	track: { language: string; createdAt: number; url: string } | null;
	/** The job of this lesson; `percent` stays 0 while the audio is extracted. */
	job: { percent: number; canCancel: boolean } | null;
	lastError: string | null;
};

/** A refusal by its stable code; `running` names the lesson holding the single job slot. */
export class TranscriptionError extends Error {
	constructor(readonly code: string, readonly running: { lessonTitle: string; percent: number } | null = null) {
		super(code);
	}
}

function toTranscription(value: unknown): Transcription {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TranscriptionError('invalid_response');
	const raw = value as { available?: unknown; can_generate?: unknown; languages?: unknown; track?: { language?: unknown; created_at?: unknown; url?: unknown } | null; job?: { percent?: unknown; can_cancel?: unknown } | null; last_error?: unknown };
	const { track, job } = raw;
	const createdAt = Number(track?.created_at);
	const validTrack = typeof track?.url === 'string' && typeof track.language === 'string' && Number.isFinite(createdAt);
	return {
		available: raw.available === true,
		canGenerate: raw.can_generate === true,
		languages: Array.isArray(raw.languages) ? raw.languages.filter((code): code is string => typeof code === 'string') : [],
		track: validTrack ? { language: track.language as string, createdAt, url: track.url as string } : null,
		job: job ? { percent: Number(job.percent) || 0, canCancel: job.can_cancel === true } : null,
		lastError: typeof raw.last_error === 'string' ? raw.last_error : null
	};
}

async function send(path: string, init?: RequestInit): Promise<Response> {
	const response = await accountFetch(path, init);
	if (response.ok) return response;
	const body = await response.json().catch(() => null) as { error?: unknown; running?: { lesson_title?: unknown; percent?: unknown } | null } | null;
	const running = typeof body?.running?.lesson_title === 'string' ? { lessonTitle: body.running.lesson_title, percent: Number(body.running.percent) || 0 } : null;
	throw new TranscriptionError(typeof body?.error === 'string' ? body.error : `http_${response.status}`, running);
}

const route = (mediaId: string) => `/api/media/${encodeURIComponent(mediaId)}/transcription`;

export const readTranscription = async (mediaId: string, signal?: AbortSignal) => toTranscription(await (await send(route(mediaId), signal ? { signal } : undefined)).json());

export const startTranscription = async (mediaId: string, language: string) =>
	toTranscription(await (await send(route(mediaId), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language }) })).json());

export async function cancelTranscription(mediaId: string): Promise<void> {
	try {
		await send(route(mediaId), { method: 'DELETE' });
	} catch (cause) {
		// It ended on its own first: there is nothing left to cancel.
		if (!(cause instanceof TranscriptionError && cause.code === 'no_job')) throw cause;
	}
}

export async function deleteTranscription(mediaId: string): Promise<void> {
	await send(`/api/admin/media/${encodeURIComponent(mediaId)}/transcription`, { method: 'DELETE' });
}

/**
 * The lesson with its generated track listed among the subtitle files, so the player and the transcript treat it
 * like a sidecar. The course's own .vtt/.srt stay first and remain the default; files the player cannot show come
 * after it. The name carries no language tag, so a language preference never ranks it above a sidecar.
 */
export function withGeneratedTrack(lesson: Lesson, mediaId: string, track: Transcription['track']): Lesson {
	if (!track) return lesson;
	const language = track.language === 'auto' ? '' : ` (${track.language.toUpperCase()})`;
	const generated: FileEntry = {
		name: `${tr('Generated automatically', 'Gerada automaticamente')}${language}.vtt`,
		path: `generated/${mediaId}.vtt`,
		mediaId: `generated:${mediaId}`,
		kind: 'subtitle',
		size: 0,
		generatedUrl: `${track.url}?v=${track.createdAt}`
	};
	const shown = (file: FileEntry) => ['vtt', 'srt'].includes(subtitleFormat(file.path)) && file.availability?.trim().toLowerCase() !== 'missing';
	return { ...lesson, subtitles: [...lesson.subtitles.filter(shown), generated, ...lesson.subtitles.filter((file) => !shown(file))] };
}
