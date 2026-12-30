import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from './i18n';
import { selectPlayableSubtitle } from './player';
import { cancelTranscription, deleteTranscription, readTranscription, startTranscription, TranscriptionError, withGeneratedTrack, type Transcription } from './transcription';
import { HttpTransport, type Lesson } from './transport';

const status: Transcription = {
	available: true,
	canGenerate: true,
	languages: ['auto', 'pt'],
	track: { language: 'pt', createdAt: 1_767_000_000, url: '/api/media/m1/transcription.vtt' },
	job: { percent: 45, canCancel: true },
	lastError: null
};

const rawStatus = {
	available: true,
	can_generate: true,
	languages: ['auto', 'pt'],
	track: { language: 'pt', created_at: 1_767_000_000, url: '/api/media/m1/transcription.vtt' },
	job: { percent: 45, language: 'auto', can_cancel: true },
	last_error: null
};

const lesson: Lesson = {
	title: 'Lesson',
	path: 'c/Lesson',
	media: [{ name: 'Lesson.webm', path: 'c/Lesson.webm', size: 1, kind: 'media', mediaId: 'm1', availability: 'available' }],
	subtitles: [
		{ name: 'Lesson.en.vtt', path: 'c/Lesson.en.vtt', size: 1, kind: 'subtitle', mediaId: 'sub-en', availability: 'available' },
		{ name: 'Lesson.ass', path: 'c/Lesson.ass', size: 1, kind: 'subtitle', mediaId: 'sub-ass' },
		{ name: 'Lesson.pt-BR.vtt', path: 'c/Lesson.pt-BR.vtt', size: 1, kind: 'subtitle', mediaId: 'sub-pt', availability: 'missing' }
	],
	materials: []
};

beforeEach(() => {
	setLocale('en', null);
});

afterEach(() => {
	vi.unstubAllGlobals();
	setLocale('en', null);
});

describe('transcription client', () => {
	it('reads and normalizes the status object', async () => {
		const fetchMock = vi.fn().mockResolvedValue(Response.json(rawStatus));
		vi.stubGlobal('fetch', fetchMock);
		await expect(readTranscription('m/1')).resolves.toEqual(status);
		expect(fetchMock.mock.calls[0][0]).toBe('/api/media/m%2F1/transcription');
		expect(fetchMock.mock.calls[0][1]?.method).toBeUndefined();
	});

	it('fills defaults for missing or malformed fields', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ available: 'yes', languages: ['pt', 3], track: { url: 4 } })));
		await expect(readTranscription('m1')).resolves.toEqual({ available: false, canGenerate: false, languages: ['pt'], track: null, job: null, lastError: null });
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ available: true, track: { language: 'pt', created_at: 'not-a-date', url: '/x.vtt' } })));
		await expect(readTranscription('m1')).resolves.toMatchObject({ available: true, track: null });
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(null)));
		await expect(readTranscription('m1')).rejects.toMatchObject({ code: 'invalid_response' });
	});

	it('starts a job with the chosen language', async () => {
		const fetchMock = vi.fn().mockResolvedValue(Response.json({ ...rawStatus, can_generate: false }, { status: 202 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(startTranscription('m1', 'pt')).resolves.toMatchObject({ canGenerate: false, job: { percent: 45, canCancel: true } });
		expect(fetchMock.mock.calls[0][0]).toBe('/api/media/m1/transcription');
		expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language: 'pt' }) });
	});

	it('maps a busy refusal with the running lesson shape, or without it', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
			error: 'transcription_busy',
			running: { media_id: 'm2', course_id: 'c', lesson_title: 'Lesson 2', percent: 45 }
		}, { status: 409 })));
		const busy = await startTranscription('m1', 'auto').catch((error: unknown) => error);
		expect(busy).toBeInstanceOf(TranscriptionError);
		expect(busy).toMatchObject({ code: 'transcription_busy', running: { lessonTitle: 'Lesson 2', percent: 45 } });

		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'transcription_busy', running: null }, { status: 409 })));
		await expect(startTranscription('m1', 'auto')).rejects.toMatchObject({ code: 'transcription_busy', running: null });
	});

	it('falls back to the HTTP status when the body is not JSON', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('busy', { status: 503 })));
		await expect(readTranscription('m1')).rejects.toMatchObject({ code: 'http_503', running: null });
	});

	it('treats cancelling a finished job as done but reports other refusals', async () => {
		const fetchMock = vi.fn().mockResolvedValue(Response.json({ error: 'no_job' }, { status: 404 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(cancelTranscription('m1')).resolves.toBeUndefined();
		expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'DELETE' });

		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'transcription_not_permitted' }, { status: 403 })));
		await expect(cancelTranscription('m1')).rejects.toMatchObject({ code: 'transcription_not_permitted' });
	});

	it('deletes the finished track through the admin route', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(deleteTranscription('m/1')).resolves.toBeUndefined();
		expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/media/m%2F1/transcription');
		expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'DELETE' });
	});
});

describe('withGeneratedTrack', () => {
	const track = { language: 'pt', createdAt: 1_767_000_000, url: '/api/media/m1/transcription.vtt' };

	it('keeps sidecar subtitles first and adds the generated track before unsupported files', () => {
		const merged = withGeneratedTrack(lesson, 'm1', track);
		expect(merged).not.toBe(lesson);
		expect(lesson.subtitles.map((file) => file.name)).toEqual(['Lesson.en.vtt', 'Lesson.ass', 'Lesson.pt-BR.vtt']);
		expect(merged.subtitles.map((file) => file.name)).toEqual(['Lesson.en.vtt', 'Generated automatically (PT).vtt', 'Lesson.ass', 'Lesson.pt-BR.vtt']);
		const generated = merged.subtitles[1];
		expect(generated).toMatchObject({
			path: 'generated/m1.vtt',
			mediaId: 'generated:m1',
			kind: 'subtitle',
			size: 0,
			generatedUrl: '/api/media/m1/transcription.vtt?v=1767000000'
		});
		expect(new HttpTransport().mediaUrl(generated, 'c')).toBe(generated.generatedUrl);
		expect(selectPlayableSubtitle(merged.subtitles, undefined, 'pt-BR')).toBe(merged.subtitles[0]);
		// An unsupported sidecar with the preferred language must not hide the readable generated track.
		const assOnly = withGeneratedTrack({ ...lesson, subtitles: [{ name: 'Lesson.en.ass', path: 'c/Lesson.en.ass', size: 1, kind: 'subtitle', mediaId: 'sub-ass' }] }, 'm1', track);
		expect(selectPlayableSubtitle(assOnly.subtitles, undefined, 'en')?.mediaId).toBe('generated:m1');
	});

	it('selects the generated track when the lesson has no sidecar and names the language only when known', () => {
		const onlyGenerated = withGeneratedTrack({ ...lesson, subtitles: [] }, 'm1', track);
		expect(selectPlayableSubtitle(onlyGenerated.subtitles, undefined, 'en')?.mediaId).toBe('generated:m1');
		expect(onlyGenerated.subtitles[0].name).toBe('Generated automatically (PT).vtt');
		expect(withGeneratedTrack({ ...lesson, subtitles: [] }, 'm1', { ...track, language: 'auto' }).subtitles[0].name).toBe('Generated automatically.vtt');
	});

	it('localizes the track name and keeps the lesson when there is no track', () => {
		setLocale('pt-BR', null);
		expect(withGeneratedTrack({ ...lesson, subtitles: [] }, 'm1', track).subtitles[0].name).toBe('Gerada automaticamente (PT).vtt');
		expect(withGeneratedTrack(lesson, 'm1', null)).toBe(lesson);
	});

	it('changes the address when the track is regenerated', () => {
		const regenerated = withGeneratedTrack(lesson, 'm1', { ...track, createdAt: track.createdAt + 1 });
		expect(regenerated.subtitles.find((file) => file.generatedUrl)?.generatedUrl).toBe('/api/media/m1/transcription.vtt?v=1767000001');
	});
});
