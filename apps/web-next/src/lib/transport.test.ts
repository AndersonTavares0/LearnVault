import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { setLocale } from './i18n';
import type { NewPdfAnnotation } from './transport';
import { findLesson } from './router';
import { SESSION_EXPIRED_EVENT } from './session-guard';
import { backupErrorMessage, credentialsChangeMessage, desktopCoverUrl, desktopMediaUrl, DesktopTransport, FocusSessionConflict, HttpTransport, InvalidFocusSession, lessonFromNode, MAX_COVER_BYTES, normalizeBookmark, normalizeCatalog, normalizeFocusSession, normalizeFocusSummary, normalizeLocalUser, normalizeRecentStudy, normalizeRewardSummary, normalizeStudyState, normalizeSearchResults, normalizeSourceListing, normalizeSourceRoots, normalizeSourceRootsResult, normalizeSourceScan, normalizeStudyProgress, normalizeStudySummary, normalizeSyncResult, normalizeSyncState, normalizeUpdateStatus, normalizeUser, STUDY_NOT_AVAILABLE, CATALOG_LIMITS, validSyncServerUrl, type Transport } from './transport';

// Tauri is only loaded on the desktop: outside it the module is replaced by the mock, so
// the suite never touches `window.__TAURI_INTERNALS__`.
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

beforeEach(() => {
	setLocale('pt-BR');
});

describe('transport contract', () => {
	it('returns the same catalog object while the server sends the same ETag', async () => {
		const respond = (etag: string, title: string) => new Response(JSON.stringify({ complete: true, loose_files: [], nodes: [{ title, path: 'c', role: 'course', course_id: 'c', files: [], loose_files: [], children: [] }] }), { headers: { etag } });
		vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(respond('"a"', 'One')).mockResolvedValueOnce(respond('"a"', 'One')).mockResolvedValueOnce(respond('"b"', 'Two')));
		const http = new HttpTransport();
		const first = await http.catalog();
		expect(await http.catalog()).toBe(first);
		expect((await http.catalog()).nodes[0].title).toBe('Two');
	});

	it('exposes the HTTP transport seam without routing assumptions', () => {
		const methods: (keyof Transport)[] = ['me', 'login', 'logout', 'catalog', 'importCourse', 'importCoursePath', 'removeCourse', 'rescan', 'updateCredentials', 'studyProgress', 'recordPosition', 'setCompleted', 'recentStudy', 'studyState', 'studySummary', 'listNotes', 'search', 'createNote', 'updateNote', 'deleteNote', 'listBookmarks', 'createBookmark', 'deleteBookmark', 'listPdfAnnotations', 'createPdfAnnotation', 'updatePdfAnnotation', 'deletePdfAnnotation', 'listFlashcards', 'createFlashcard', 'updateFlashcard', 'deleteFlashcard', 'reviewFlashcard', 'listFavorites', 'setCourseFavorite', 'setLessonFavorite', 'recordFocusSession', 'listFocusSessions', 'focusSummary', 'rewardSummary', 'claimDailyMission', 'setWeeklyGoal', 'syncState', 'syncConfigure', 'syncSignIn', 'syncSignOut', 'syncNow', 'userAvatarUrl', 'uploadUserAvatar', 'deleteUserAvatar', 'checkUpdate', 'downloadUpdate', 'restartToUpdate', 'updateHistory', 'mediaUrl', 'coverUrl', 'importCourseCover', 'removeCourseCover', 'mediaCapabilities', 'transcodeUrl', 'openInSystemPlayer'];
		expect(methods).toHaveLength(60);
	});
	it('does not advertise the system player over HTTP', async () => {
		const fetchMock = vi.fn().mockResolvedValue(Response.json({ transcoding: true, systemPlayer: true }));
		vi.stubGlobal('fetch', fetchMock);
		try {
			await expect(new HttpTransport().mediaCapabilities()).resolves.toEqual({ transcoding: true, supportedCodecs: [] });
			expect(fetchMock).toHaveBeenCalledWith('/api/media/capabilities');
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it('sends per-account feature permission updates using the API field names', async () => {
		const fetchMock = vi.fn().mockResolvedValue(Response.json({ user_id: 'student', username: 'student', is_admin: false, created_at: 1, can_transcribe: true, can_use_ai: false }));
		vi.stubGlobal('fetch', fetchMock);
		try {
			await expect(new HttpTransport().updateUser('student', { canTranscribe: true, canUseAi: false })).resolves.toMatchObject({ canTranscribe: true, canUseAi: false });
			expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/users/student');
			expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ can_transcribe: true, can_use_ai: false });
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it('tells a rate-limited sign-in apart from wrong credentials', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 429 })));
		await expect(new HttpTransport().login('admin', 'x')).rejects.toThrow(/(Too many sign-in attempts|Muitas tentativas)/);
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
		await expect(new HttpTransport().login('admin', 'x')).rejects.toThrow(/(Incorrect username or password|Usuário ou senha incorretos)/);
		vi.unstubAllGlobals();
	});
	it('names the account of the page on every request until it signs out, and reports a refusal as neither saved nor rejected', async () => {
		const me = (user_id: string) => Response.json({ user_id, username: user_id, is_admin: false, must_change_credentials: false });
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const http = new HttpTransport();
		const sent = () => new Headers(fetchMock.mock.lastCall![1]?.headers).get('X-LearnVault-User');
		const announced = vi.fn();
		window.addEventListener(SESSION_EXPIRED_EVENT, announced);
		try {
			fetchMock.mockResolvedValueOnce(me('ana'));
			await http.me();
			expect(sent()).toBeNull();
			// The cookie now opens another account: the page still speaks for the first one.
			fetchMock.mockResolvedValueOnce(me('bia'));
			expect((await http.me())?.userId).toBe('bia');
			fetchMock.mockResolvedValueOnce(Response.json({ error: 'account_changed' }, { status: 409 }));
			const session = { id: 's', kind: 'focus' as const, plannedSeconds: 1, actualSeconds: 1, completed: true, startedAt: 1, endedAt: 2 };
			const refusal = await http.recordFocusSession(session).catch((error: unknown) => error);
			expect(sent()).toBe('ana');
			expect(new Headers(fetchMock.mock.lastCall![1].headers).get('Content-Type')).toBe('application/json');
			expect(refusal).toBeInstanceOf(Error);
			expect(refusal).not.toBeInstanceOf(FocusSessionConflict); // that one drops the session from the queue
			expect(announced).toHaveBeenCalledOnce();
			fetchMock.mockResolvedValueOnce(Response.json({ error: 'conflict' }, { status: 409 }));
			await expect(http.recordFocusSession(session)).rejects.toBeInstanceOf(FocusSessionConflict);
			fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
			await http.logout();
			expect(sent()).toBe('ana');
			fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
			await http.listNotes().catch(() => undefined);
			expect(sent()).toBeNull();
		} finally {
			window.removeEventListener(SESSION_EXPIRED_EVENT, announced);
			vi.unstubAllGlobals();
		}
	});
	it('says the session ended only when the server says so', async () => {
		const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 })).mockResolvedValueOnce(new Response(null, { status: 503 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(new HttpTransport().me()).resolves.toBeNull();
		await expect(new HttpTransport().me()).rejects.toThrow();
		vi.unstubAllGlobals();
	});
	it('turns an unreachable server into a readable error and keeps cancellations as they are', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
		await expect(new HttpTransport().catalog()).rejects.toThrow(/(Cannot reach the LearnVault server|Não foi possível falar com o servidor)/);
		const abort = new DOMException('The operation was aborted.', 'AbortError');
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abort));
		await expect(new HttpTransport().catalog()).rejects.toBe(abort);
		vi.unstubAllGlobals();
	});
	it('does not offer native folder selection over HTTP', async () => {
		await expect(new HttpTransport().importCourse()).rejects.toThrow('desktop é quem escolhe pastas');
	});
	it('registers and removes a server course through the admin endpoints', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);

		await new HttpTransport().importCoursePath('C:\\cursos\\Física');
		expect(fetchMock).toHaveBeenCalledWith('/api/admin/courses', expect.objectContaining({ method: 'POST', body: JSON.stringify({ path: 'C:\\cursos\\Física' }) }));

		await new HttpTransport().removeCourse('course one');
		expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/courses/course%20one', { method: 'DELETE' });
		vi.unstubAllGlobals();
	});
	it('maps the stable server import errors to actionable messages', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'course_already_registered' }), { status: 400 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(new HttpTransport().importCoursePath('C:\\cursos')).rejects.toThrow('Este curso já está importado.');

		fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'invalid_course_path' }), { status: 400 }));
		await expect(new HttpTransport().importCoursePath('C:\\nao-existe')).rejects.toThrow('A pasta informada não existe ou não pode ser lida no servidor.');

		fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'overlapping_course' }), { status: 409 }));
		await expect(new HttpTransport().importCoursePath('C:\\cursos')).rejects.toThrow('Esta pasta está dentro de um curso já importado, ou contém um.');

		fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'payload_too_large' }), { status: 413 }));
		await expect(new HttpTransport().createNote('m', 0, 'x')).rejects.toThrow('Isto é longo demais para salvar. Encurte e tente de novo.');

		fetchMock.mockResolvedValue(new Response(null, { status: 503 }));
		await expect(new HttpTransport().importCoursePath('C:\\cursos')).rejects.toThrow('O servidor está ocupado; tente de novo em instantes.');
		vi.unstubAllGlobals();
	});
	it('troca credenciais temporárias pelo contrato autenticado', async () => {
		const user = { user_id: 'u1', username: 'novo', is_admin: true, must_change_credentials: false };
		const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(user), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(new HttpTransport().updateCredentials('novo', 'senha suficientemente longa')).resolves.toMatchObject({ username: 'novo', mustChangeCredentials: false });
		expect(fetchMock).toHaveBeenCalledWith('/api/account/credentials', expect.objectContaining({ method: 'POST' }));
		vi.unstubAllGlobals();
	});
	it('builds media and caption URLs from the course identity and the path on HTTP', () => {
		const transport = new HttpTransport();
		expect(transport.mediaUrl({ name: 'aula.mp4', path: 'módulo/aula.mp4', size: 1, kind: 'media', mediaId: 'm1' }, 'course-1')).toBe('/api/media?course=course-1&path=m%C3%B3dulo%2Faula.mp4');
		expect(transport.mediaUrl({ name: 'aula.vtt', path: 'legendas/aula.vtt', size: 1, kind: 'subtitle', mediaId: 's1' }, 'course one')).toBe('/api/media?course=course%20one&path=legendas%2Faula.vtt');
	});
	it('builds on-demand transcoding URLs with seek start and reencode options on HTTP', () => {
		const transport = new HttpTransport();
		expect(transport.transcodeUrl({ name: 'aula.mkv', path: 'video/aula.mkv', size: 1, kind: 'media' }, 'c1', 12.5)).toBe('/api/media/transcode?course=c1&path=video%2Faula.mkv&start=12.5');
		expect(transport.transcodeUrl({ name: 'aula.mkv', path: 'video/aula.mkv', size: 1, kind: 'media' }, 'c1', 0, true)).toBe('/api/media/transcode?course=c1&path=video%2Faula.mkv&start=0&reencode=true');
	});
	it('builds desktop media URLs from the authorized media id, never the raw path', () => {
		const transport = new DesktopTransport();
		// The IDs are UUID v7 generated by the domain: safe ASCII, no percent-encoding, which
		// preserves the contract of Rust's strict parser.
		const uuid = '0192f0e0-1111-7abc-8def-0123456789ab';
		// Pinning the Linux `userAgent` isolates the scheme's shape from the platform running the
		// suite: the desktop bundle is the same and only the URL base changes per platform.
		vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)' });
		try {
			expect(transport.mediaUrl({ name: 'foto.png', path: 'Curso privado/foto.png', size: 1, kind: 'material', mediaId: uuid })).toBe(`learnvault-media://localhost/${uuid}`);
			expect(transport.mediaUrl({ name: 'aula.mp4', path: 'Curso privado/aula.mp4', size: 1, kind: 'media', mediaId: 'v1' })).toBe('learnvault-media://localhost/v1');
			expect(transport.mediaUrl({ name: 'aula.vtt', path: 'Curso privado/aula.vtt', size: 1, kind: 'subtitle', mediaId: 's1' })).toBe('learnvault-media://localhost/s1');
			// A file without an authorized identity is not addressable.
			expect(transport.mediaUrl({ name: 'x.pdf', path: 'Curso privado/x.pdf', size: 1, kind: 'material' })).toBeNull();
			const url = transport.mediaUrl({ name: 'x.pdf', path: 'Curso privado/x.pdf', size: 1, kind: 'material', mediaId: 'm1' })!;
			expect(url).toBe('learnvault-media://localhost/m1');
			expect(url).not.toContain('Curso privado');
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it('addresses the desktop protocol through the WebView2 http.localhost prefix on Windows', () => {
		// Root-cause regression: on Windows WebView2 does not resolve `learnvault-media://`.
		// The runtime only delivers the scheme when the webview asks for
		// `http://learnvault-media.localhost/<id>` and then reverts it for the handler.
		const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
		const uuid = '0192f0e0-2222-7abc-8def-0123456789ab';
		const transport = new DesktopTransport();
		vi.stubGlobal('navigator', { userAgent: windows });
		try {
			const url = transport.mediaUrl({ name: 'foto.png', path: 'Curso privado/foto.png', size: 1, kind: 'material', mediaId: uuid })!;
			expect(url).toBe(`http://learnvault-media.localhost/${uuid}`);
			expect(url).not.toContain('Curso privado');
			expect(transport.mediaUrl({ name: 'aula.mp4', path: 'Curso privado/aula.mp4', size: 1, kind: 'media', mediaId: 'v1' })).toBe('http://learnvault-media.localhost/v1');
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it('keeps the direct scheme on Linux and macOS and only changes the base per platform', () => {
		const uuid = '0192f0e0-3333-7abc-8def-0123456789ab';
		expect(desktopMediaUrl(uuid, 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe(`learnvault-media://localhost/${uuid}`);
		expect(desktopMediaUrl(uuid, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe(`learnvault-media://localhost/${uuid}`);
		expect(desktopMediaUrl(uuid, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0')).toBe(`http://learnvault-media.localhost/${uuid}`);
	});
	it('addresses the desktop protocol through the http.localhost prefix on Android, like Windows', () => {
		// wry's workaround is the same on WebView2 (Windows) and the Android webview (both
		// Chromium): `http://<scheme>.localhost` is reverted to the scheme before the handler.
		// Without it Android would fall to the direct scheme, which Chromium does not resolve.
		const uuid = '0192f0e0-4444-7abc-8def-0123456789ab';
		const android = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
		expect(desktopMediaUrl(uuid, android)).toBe(`http://learnvault-media.localhost/${uuid}`);
	});
	it('posts the admin rescan endpoint and maps a conflict and an empty registry', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
		vi.stubGlobal('fetch', fetchMock);
		await new HttpTransport().rescan();
		expect(fetchMock).toHaveBeenCalledWith('/api/admin/catalog/rescan', { method: 'POST', headers: { Prefer: 'respond-async' } });
		fetchMock.mockResolvedValue(Response.json({ complete: false, failed_courses: 1, discovered: [] }));
		await expect(new HttpTransport().rescan()).resolves.toMatchObject({ complete: false, failedCourses: 1 });
		fetchMock.mockResolvedValue(new Response(null, { status: 409 }));
		await expect(new HttpTransport().rescan()).rejects.toThrow('Já existe um rescan em andamento.');
		await expect(new HttpTransport().rescan()).rejects.toMatchObject({ name: 'RescanBusyError' });
		fetchMock.mockResolvedValue(new Response(null, { status: 400 }));
		await expect(new HttpTransport().rescan()).rejects.toThrow('Nenhum curso foi importado ainda.');
		await expect(new HttpTransport().rescan()).rejects.toMatchObject({ name: 'NoCoursesError' });
		// Any other failure stays an ordinary error with no special name.
		fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
		await expect(new HttpTransport().rescan()).rejects.toMatchObject({ name: 'Error' });
		vi.unstubAllGlobals();
	});
	it('polls only the returned same-origin job route and resolves its terminal result', async () => {
		vi.useFakeTimers();
		const id = '0123456789abcdef0123456789abcdef';
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(Response.json({ id }, { status: 202 }))
			.mockResolvedValueOnce(Response.json({ complete: false }))
			.mockResolvedValueOnce(Response.json({ complete: true, result: { discovered: [{ id: 'new-course', title: 'New', folder: 'New' }], complete: true, failed_courses: 0 } }));
		vi.stubGlobal('fetch', fetchMock);
		const outcome = new HttpTransport().rescan();
		await vi.advanceTimersByTimeAsync(2000);
		await expect(outcome).resolves.toMatchObject({ discovered: [{ id: 'new-course', folder: 'New' }], complete: true });
		expect(fetchMock.mock.calls).toEqual([
			['/api/admin/catalog/rescan', { method: 'POST', headers: { Prefer: 'respond-async' } }],
			[`/api/admin/catalog/rescan/${id}`],
			[`/api/admin/catalog/rescan/${id}`]
		]);
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});
	it('retries a transient job-route failure before reading the terminal result', async () => {
		vi.useFakeTimers();
		const id = '0123456789abcdef0123456789abcdef';
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(Response.json({ id }, { status: 202 }))
			.mockResolvedValueOnce(new Response(null, { status: 503 }))
			.mockResolvedValueOnce(Response.json({ complete: true, result: { discovered: [], complete: true, failed_courses: 0 } }));
		vi.stubGlobal('fetch', fetchMock);
		const outcome = new HttpTransport().rescan();
		await vi.advanceTimersByTimeAsync(3000);
		await expect(outcome).resolves.toMatchObject({ discovered: [], complete: true });
		expect(fetchMock).toHaveBeenCalledTimes(3);
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});
	it('normalizes the Rust user and recursive catalog contract', () => {
		expect(normalizeUser({ user_id: 'u1', username: 'admin', is_admin: true, must_change_credentials: true })).toEqual({ userId: 'u1', username: 'admin', role: 'admin', isAdmin: true, mustChangeCredentials: true, canTranscribe: true, canUseAi: true });
		const catalog = normalizeCatalog({ complete: true, loose_files: [], categories: [{ title: 'Física', path: '', role: 'course', course_id: 'course-1', scan_status: 'incomplete', files: [], loose_files: [{ media_id: 'loose', name: 'nota.pdf', path: 'nota.pdf', size: 3, kind: 'material', availability: 'missing', unverified: true }], children: [{ title: 'Módulo', path: 'mod', role: 'module', files: [], loose_files: [], children: [{ title: 'Aula', path: 'mod/aula', role: 'lesson', files: [{ media_id: 'm1', name: 'aula.mp4', path: 'mod/aula.mp4', size: 10, mtime_seconds: 1_760_000_000, kind: 'media', availability: 'available', unverified: false }, { media_id: 's1', name: 'aula.vtt', path: 'mod/aula.vtt', size: 2, kind: 'subtitle', availability: 'available', unverified: false }], loose_files: [], children: [] }] }] }] });
		expect(catalog.complete).toBe(true);
		expect(catalog.nodes[0]).toMatchObject({ title: 'Física', role: 'course', courseId: 'course-1', scanStatus: 'incomplete' });
		expect(catalog.nodes[0].looseFiles[0]).toMatchObject({ mediaId: 'loose', path: 'nota.pdf', availability: 'missing', unverified: true });
		expect(catalog.nodes[0].children[0].children[0].files[0].path).toBe('mod/aula.mp4');
		expect(catalog.nodes[0].children[0].children[0].files[0].mediaId).toBe('m1');
		expect(catalog.nodes[0].children[0].children[0].files[0].mtimeSeconds).toBe(1_760_000_000);
		expect(catalog.nodes[0].children[0].children[0].files[1].kind).toBe('subtitle');
		// Inner nodes do not carry a course identity: it lives only at the top.
		expect(catalog.nodes[0].children[0].courseId).toBeUndefined();
	});
	it('maps local account feature permissions and makes administrator permissions effective', () => {
		expect(normalizeLocalUser({ user_id: 'student', username: 'student', is_admin: false, created_at: 1, can_transcribe: true, can_use_ai: false })).toMatchObject({ canTranscribe: true, canUseAi: false });
		expect(normalizeLocalUser({ user_id: 'admin', username: 'admin', is_admin: true, created_at: 1, can_transcribe: false, can_use_ai: false })).toMatchObject({ canTranscribe: true, canUseAi: true });
	});
	it('rejects invalid media revision metadata when present', () => {
		const file = { media_id: 'm1', name: 'aula.mp4', path: 'aula.mp4', size: 10, kind: 'media' };
		for (const mtime_seconds of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1760000000']) {
			expect(() => normalizeCatalog({ complete: true, categories: [], loose_files: [{ ...file, mtime_seconds }] })).toThrow('Resposta inválida do servidor');
		}
	});
	it('requires media_id on canonical root loose files and preserves them when present', () => {
		// A loose root file in a canonical payload follows the same rule as nodes: identity is
		// required. Without `media_id`, the payload is refused instead of accepting an orphan file.
		expect(() => normalizeCatalog({ complete: true, categories: [], loose_files: [{ name: 'nota.pdf', path: 'nota.pdf', size: 3, kind: 'material' }] })).toThrow('Resposta inválida do servidor');
		const catalog = normalizeCatalog({ complete: true, categories: [], loose_files: [{ media_id: 'loose-1', name: 'nota.pdf', path: 'nota.pdf', size: 3, kind: 'material' }] });
		expect(catalog.looseFiles[0]).toMatchObject({ mediaId: 'loose-1', path: 'nota.pdf' });
	});
	it('accepts an empty Rust catalog without course wrappers', () => {
		// The canonical contract does not use a category envelope: `categories: []` counts as an empty
		// tree, with no artificial course nodes created. The canonical loose file carries an identity.
		const catalog = normalizeCatalog({ complete: true, categories: [], loose_files: [{ media_id: 'loose-1', name: 'nota.pdf', path: 'nota.pdf', size: 3, kind: 'material' }] });
		expect(catalog.nodes).toEqual([]);
		expect(catalog.looseFiles[0].path).toBe('nota.pdf');
	});
	it('rejects a node with a non-string course identity', () => {
		expect(() => normalizeCatalog({ complete: true, loose_files: [], categories: [{ title: 'Curso', path: '', role: 'course', course_id: 42, files: [], loose_files: [], children: [] }] })).toThrow('Resposta inválida do servidor');
	});
	it('keeps shallow recursive lessons and files addressable by path', () => {
		const catalog = normalizeCatalog({ complete: true, loose_files: [], nodes: [{ title: 'Categoria', path: 'cat', role: 'category', files: [{ media_id: 'cat-pdf', name: 'cat.pdf', path: 'cat/cat.pdf', size: 1, kind: 'material' }], loose_files: [], children: [{ title: 'Aula', path: 'cat/aula', role: 'lesson', files: [{ media_id: 'aula-mp4', name: 'aula.mp4', path: 'cat/aula.mp4', size: 4, kind: 'media' }], loose_files: [], children: [] }] }] });
		expect(catalog.nodes[0].children[0].path).toBe('cat/aula');
		expect(catalog.nodes[0].children[0].files[0].path).toBe('cat/aula.mp4');
	});
	it('rejeita catálogo legado no formato Go sem o marcador complete', () => {
		expect(() => normalizeCatalog({ categories: [{ title: 'Categoria', courses: [{ title: 'Curso', path: 'cat/curso', modules: [{ title: 'Módulo', lessons: [{ title: 'Aula', path: 'aula', media: [], subtitles: [], materials: [] }] }] }] }] })).toThrow('Resposta inválida do servidor: campo complete ausente ou inválido.');
	});

	it('prefers canonical nodes over the legacy categories field when both are present', () => {
		// The Rust contract now exposes `nodes` and `categories` with the same canonical
		// recursive tree. When both come in the payload, the SPA prefers `nodes` and never falls to the
		// categories projection to build the tree.
		const catalog = normalizeCatalog({
			complete: true,
			loose_files: [],
			nodes: [{ title: 'DaNodes', path: 'cat', role: 'category', files: [], loose_files: [], children: [] }],
			categories: [{ title: 'DaCategories', path: 'cat', role: 'category', files: [], loose_files: [], children: [] }]
		});
		expect(catalog.nodes.map((node) => node.title)).toEqual(['DaNodes']);
	});
	it('accepts a canonical payload that omits root loose files and prefers nodes over the legacy categories', () => {
		// The canonical contract serializes the tree in `nodes` and omits `loose_files` at the root when
		// there are no loose files (omitempty): absence counts as an empty list. With the `complete`
		// marker the canonical tree wins over the legacy `categories`, which is ignored.
		const catalog = normalizeCatalog({
			complete: true,
			nodes: [{
				title: 'Programação', path: 'programming', role: 'category', files: [], loose_files: [],
				children: [{
					title: 'Go', path: 'programming/go', role: 'group', files: [], loose_files: [],
					children: [{
						title: 'Primeiros passos', path: 'programming/go/first', role: 'lesson',
						files: [{ media_id: 'first-mp4', name: 'video.mp4', path: 'programming/go/first/video.mp4', size: 42, kind: 'media' }],
						loose_files: [], children: []
					}]
				}]
			}],
			categories: [{
				title: 'Programação', path: 'programming',
				courses: [{
					title: 'Go', path: 'programming/go',
					modules: [{ title: 'Primeiros passos', path: 'programming/go/first', lessons: [{ title: 'Primeiros passos', path: 'programming/go/first', media: [{ name: 'video.mp4', path: 'programming/go/first/video.mp4', size: 42 }], subtitles: [], materials: [] }] }]
				}]
			}]
		});
		expect(catalog.looseFiles).toEqual([]);
		expect(catalog.nodes[0].path).toBe('programming');
		expect(findLesson(catalog, 'programming', 'programming/go/first')?.media[0].path).toBe('programming/go/first/video.mp4');
	});
	it('falls back to populated legacy categories when nodes is empty', () => {
		// An empty `nodes` must not hide the legacy tree delivered in `categories`.
		const catalog = normalizeCatalog({
			complete: true,
			nodes: [],
			loose_files: [],
			categories: [{ title: 'Legado', path: 'cat', role: 'category', files: [], loose_files: [], children: [{ title: 'Aula', path: 'cat/aula', role: 'lesson', files: [{ media_id: 'a-mp4', name: 'a.mp4', path: 'cat/aula.mp4', size: 4, kind: 'media' }], loose_files: [], children: [] }] }]
		});
		expect(catalog.nodes[0].title).toBe('Legado');
		expect(catalog.nodes[0].children[0].path).toBe('cat/aula');
	});
	it('rejects an explicit non-boolean complete marker instead of treating it as Go', () => {
		// A present `complete` must be a boolean: a `null`/string/object must not be read
		// as "no marker" and fall to the Go fallback.
		const categories = [{ title: 'Legado', path: 'cat', courses: [{ title: 'C', path: 'c', modules: [] }] }];
		const nodes = [{ title: 'Cat', path: 'cat', role: 'category', files: [], loose_files: [], children: [] }];
		for (const complete of [null, 'true', 'false', 1, {}, []]) {
			expect(() => normalizeCatalog({ complete, nodes, categories })).toThrow('Resposta inválida do servidor');
		}
	});
	it('rejeita payload de catálogo quando o marcador complete está ausente', () => {
		const nodes = [{ title: 'Cat', path: 'cat', role: 'category', files: [], loose_files: [], children: [] }];
		expect(() => normalizeCatalog({ nodes })).toThrow('Resposta inválida do servidor: campo complete ausente ou inválido.');
		expect(() => normalizeCatalog({ categories: [] })).toThrow('Resposta inválida do servidor: campo complete ausente ou inválido.');
	});
	it('routes a canonical payload strictly through Rust even when categories look like Go courses', () => {
		// `complete: true` + empty `nodes` + Go-shaped `categories`: the payload is canonical, so
		// the legacy Go shape cannot serve as a fallback. The `courses` are not canonical nodes and the
		// payload is refused instead of becoming a Go catalog.
		expect(() => normalizeCatalog({ complete: true, nodes: [], categories: [{ title: 'Legado', path: 'cat', courses: [{ title: 'C', path: 'c', modules: [] }] }] })).toThrow('Resposta inválida do servidor');
		// An empty canonical `nodes`, with no categories, is still a valid empty catalog.
		const empty = normalizeCatalog({ complete: true, nodes: [] });
		expect(empty.nodes).toEqual([]);
		expect(empty.looseFiles).toEqual([]);
	});
	it('rejects Go-only courses fields in a canonical payload instead of yielding empty content', () => {
		// Even with `role` present (which would make the node "parse"), a Go-only `courses` in a
		// canonical payload without nodes would be silently discarded, becoming empty content.
		expect(() => normalizeCatalog({
			complete: true,
			nodes: [],
			categories: [{ title: 'Legado', path: 'cat', role: 'category', courses: [{ title: 'C', path: 'c', modules: [] }] }]
		})).toThrow('Resposta inválida do servidor');
		// A recursive `categories` (legacy Rust) without `courses` is still accepted.
		const legacy = normalizeCatalog({ complete: true, categories: [{ title: 'Legado', path: 'cat', role: 'category', files: [], loose_files: [], children: [] }] });
		expect(legacy.nodes[0].title).toBe('Legado');
	});
	it('rejects an explicitly malformed nodes field instead of falling back to categories', () => {
		// A present `nodes` of an invalid type is a malformed payload: falling to `categories`
		// would hide the error instead of refusing it, and the canonical tree would become ambiguous.
		const categories = [{ title: 'Legado', path: 'cat', role: 'category', files: [], loose_files: [], children: [] }];
		for (const nodes of [null, 'nodes', 42, true, {}]) {
			expect(() => normalizeCatalog({ nodes, categories })).toThrow('Resposta inválida do servidor');
		}
	});
	it('falls back to categories only when nodes is absent', () => {
		const catalog = normalizeCatalog({ complete: true, categories: [{ title: 'Legado', path: 'cat', role: 'category', files: [], loose_files: [], children: [] }] });
		expect(catalog.nodes[0].title).toBe('Legado');
	});
	it('preserves lessons through unknown group descendants in the canonical tree', () => {
		const catalog = normalizeCatalog({
			complete: true,
			nodes: [{
				title: 'Programação', path: 'programming', role: 'category', files: [], loose_files: [],
				children: [{
					title: 'Grupo', path: 'programming/grupo', role: 'group', files: [], loose_files: [],
					children: [{
						title: 'Básico', path: 'programming/grupo/basics', role: 'group', files: [], loose_files: [],
						children: [{ title: 'Aula', path: 'programming/grupo/basics/first', role: 'lesson', files: [{ media_id: 'v-mp4', name: 'v.mp4', path: 'programming/grupo/basics/first/v.mp4', size: 9, kind: 'media' }], loose_files: [], children: [] }]
					}]
				}]
			}]
		});
		expect(catalog.nodes[0].children[0].children[0].children[0].path).toBe('programming/grupo/basics/first');
		expect(lessonFromNode(catalog.nodes[0].children[0].children[0].children[0]).media.map((file) => file.path)).toEqual(['programming/grupo/basics/first/v.mp4']);
	});
	it('preserves lessons when a module sits directly under a category without a course level', () => {
		const catalog = normalizeCatalog({
			complete: true,
			loose_files: [],
			nodes: [{ title: 'Cat', path: 'Cat', role: 'category', files: [], loose_files: [], children: [{ title: 'Curso', path: 'Cat/Curso', role: 'module', files: [], loose_files: [], children: [{ title: 'Aula', path: 'Cat/Curso/Aula', role: 'lesson', files: [{ media_id: 'a-mp4', name: 'a.mp4', path: 'Cat/Curso/Aula/a.mp4', size: 1, kind: 'media' }], loose_files: [], children: [] }] }] }]
		});
		expect(catalog.nodes[0].children[0].children[0].path).toBe('Cat/Curso/Aula');
		expect(findLesson(catalog, 'Cat', 'Cat/Curso/Aula')?.media[0].path).toBe('Cat/Curso/Aula/a.mp4');
	});
	it('prefers canonical nodes when the legacy categories carry Go-shaped courses', () => {
		// The Rust server now sends recursive `nodes` and `categories` in the legacy shape of the
		// Go service (`courses`/`modules`/`lessons`). The SPA uses `nodes` to build the tree and
		// reprojects the categories, without confusing the two shapes.
		const catalog = normalizeCatalog({
			complete: true,
			loose_files: [],
			nodes: [{ title: 'DaNodes', path: 'cat', role: 'category', files: [], loose_files: [], children: [] }],
			categories: [{ title: 'DaCategories', path: 'cat', courses: [{ title: 'Curso', path: 'cat/curso', modules: [{ title: 'Mod', path: 'cat/curso/mod', lessons: [{ title: 'Aula', path: 'cat/curso/mod/aula', media: [{ name: 'v.mp4', path: 'cat/curso/mod/aula/v.mp4', size: 1 }], subtitles: [], materials: [] }] }] }] }]
		});
		expect(catalog.nodes[0].title).toBe('DaNodes');
		// The canonical tree comes from `nodes`; the payload's legacy `categories` is not copied.
		expect(catalog.nodes.map((node) => node.title)).toEqual(['DaNodes']);
	});
	it('keeps a node of an unknown role in the canonical tree instead of dropping it', () => {
		// An unknown role (for example a future `group`) must not disappear: the canonical
		// tree preserves it with its files, and the legacy projection descends through it.
		const catalog = normalizeCatalog({
			complete: true,
			nodes: [{
				title: 'Cat', path: 'cat', role: 'category', files: [], loose_files: [],
				children: [{
					title: 'Grupo', path: 'cat/grupo', role: 'group',
					files: [{ media_id: 'guia-pdf', name: 'guia.pdf', path: 'cat/grupo/guia.pdf', size: 2, kind: 'material' }],
					loose_files: [], children: []
				}]
			}]
		});
		expect(catalog.nodes[0].children[0].role).toBe('group');
		expect(catalog.nodes[0].children[0].files[0].path).toBe('cat/grupo/guia.pdf');
		// The file of the unknown-role node stays accessible: `lessonFromNode` treats it
		// as material (catch-all) instead of discarding it.
		expect(lessonFromNode(catalog.nodes[0].children[0]).materials.map((file) => file.path)).toEqual(['cat/grupo/guia.pdf']);
	});
	it('keeps an unknown file kind instead of dropping it from the lesson projection', () => {
		// A `kind` the SPA does not know yet must not make the file disappear: the canonical
		// tree preserves the original value and the lesson treats it as material (catch-all).
		const catalog = normalizeCatalog({
			complete: true,
			nodes: [{
				title: 'Cat', path: 'cat', role: 'category', files: [], loose_files: [],
				children: [{
					title: 'Aula', path: 'cat/aula', role: 'lesson',
					files: [{ media_id: 'extra-bin', name: 'extra.bin', path: 'cat/aula/extra.bin', size: 1, kind: 'bonus' }],
					loose_files: [], children: []
				}]
			}]
		});
		expect(catalog.nodes[0].children[0].files[0].kind).toBe('bonus');
		const lesson = lessonFromNode(catalog.nodes[0].children[0]);
		expect(lesson.media).toEqual([]);
		expect(lesson.subtitles).toEqual([]);
		expect(lesson.materials.map((file) => file.path)).toEqual(['cat/aula/extra.bin']);
	});
	it('keeps a top-level node of an unknown role searchable instead of dropping it', () => {
		// An unknown top-level role does not vanish from the payload: the canonical tree keeps it and the
		// lesson search keeps reaching its descendants.
		const catalog = normalizeCatalog({
			complete: true,
			nodes: [{
				title: 'Coleção', path: 'colecao', role: 'collection', files: [], loose_files: [],
				children: [{
					title: 'Aula', path: 'colecao/aula', role: 'lesson',
					files: [{ media_id: 'm1', name: 'v.mp4', path: 'colecao/aula/v.mp4', size: 1, kind: 'media' }],
					loose_files: [], children: []
				}]
			}]
		});
		expect(catalog.nodes[0].role).toBe('collection');
		expect(findLesson(catalog, 'colecao', 'colecao/aula')?.media[0].path).toBe('colecao/aula/v.mp4');
		// Nothing is lost with the unknown role: the lesson stays in the canonical tree.
		expect(catalog.nodes[0].children.map((child) => child.path)).toEqual(['colecao/aula']);
	});
	it('requires a non-empty media_id for canonical Rust node files', () => {
		// The canonical Rust tree declares `media_id` required: a file without an identity is not
		// addressable. `complete: bool` marks the canonical contract (Rust/desktop).
		const bare = { name: 'aula.mp4', path: 'cat/aula.mp4', size: 1, kind: 'media' };
		expect(() => normalizeCatalog({ complete: true, nodes: [{ title: 'Cat', path: 'cat', role: 'category', files: [bare], loose_files: [], children: [] }] })).toThrow('Resposta inválida do servidor');
		const empty = { ...bare, media_id: '' };
		expect(() => normalizeCatalog({ complete: true, nodes: [{ title: 'Cat', path: 'cat', role: 'category', files: [], loose_files: [empty], children: [] }] })).toThrow('Resposta inválida do servidor');
		// The recursive `categories` (Rust fallback when `nodes` is empty) is also canonical.
		expect(() => normalizeCatalog({ complete: true, nodes: [], categories: [{ title: 'Cat', path: 'cat', role: 'category', files: [bare], loose_files: [], children: [] }] })).toThrow('Resposta inválida do servidor');
	});
	it('rejects a catalog deeper than the depth limit instead of overflowing the stack', () => {
		let deep: Record<string, unknown> = { title: 'Aula', path: 'aula', role: 'lesson', files: [], loose_files: [], children: [] };
		for (let level = 0; level <= CATALOG_LIMITS.depth; level++) {
			deep = { title: 'Nó', path: `n${level}`, role: 'module', files: [], loose_files: [], children: [deep] };
		}
		expect(() => normalizeCatalog({ complete: true, nodes: [deep] })).toThrow('Resposta inválida do servidor');
	});
	it('rejects a catalog with more nodes than the limit without truncating', () => {
		const leaf = { title: 'Aula', path: 'aula', role: 'lesson', files: [], loose_files: [], children: [] };
		const children = Array.from({ length: CATALOG_LIMITS.nodes }, () => leaf);
		// A category plus the children limit exceeds the total node budget.
		expect(() => normalizeCatalog({ complete: true, nodes: [{ title: 'Cat', path: 'cat', role: 'category', files: [], loose_files: [], children }] })).toThrow('Resposta inválida do servidor');
	});
	it('rejects a catalog with more files than the limit without truncating', () => {
		const file = { media_id: 'm', name: 'f', path: 'f', size: 1 };
		const files = Array.from({ length: CATALOG_LIMITS.files + 1 }, () => file);
		expect(() => normalizeCatalog({ complete: true, nodes: [{ title: 'Cat', path: 'cat', role: 'category', files, loose_files: [], children: [] }] })).toThrow('Resposta inválida do servidor');
	});
	it('rejects an explicit null root loose_files instead of treating it as absent', () => {
		expect(() => normalizeCatalog({ complete: true, nodes: [], categories: [], loose_files: null })).toThrow('Resposta inválida do servidor');
		expect(() => normalizeCatalog({ complete: true, nodes: [], looseFiles: null })).toThrow('Resposta inválida do servidor');
	});
	it('rejects a wrong-type or nested-array root loose_files', () => {
		expect(() => normalizeCatalog({ complete: true, nodes: [], loose_files: 'nao-lista' })).toThrow('Resposta inválida do servidor');
		expect(() => normalizeCatalog({ complete: true, nodes: [], loose_files: [[{ name: 'a.pdf', path: 'a.pdf', size: 1 }]] })).toThrow('Resposta inválida do servidor');
	});
	it('rejects conflicting snake_case and camelCase loose files', () => {
		expect(() => normalizeCatalog({ complete: true, nodes: [], loose_files: [], looseFiles: [{ name: 'a.pdf', path: 'a.pdf', size: 1 }] })).toThrow('conflitantes');
	});
	it('accepts equal snake_case and camelCase loose files deterministically', () => {
		const file = { media_id: 'm1', name: 'a.pdf', path: 'a.pdf', size: 1, kind: 'material' };
		const catalog = normalizeCatalog({ complete: true, nodes: [], loose_files: [file], looseFiles: [file] });
		expect(catalog.looseFiles[0].path).toBe('a.pdf');
	});
	it('rejects a present optional file field with the wrong type', () => {
		const base = { media_id: 'm1', name: 'a.pdf', path: 'a.pdf', size: 1 };
		const malformed = [
			{ ...base, media_id: 42 },
			{ ...base, media_id: null },
			{ ...base, kind: 7 },
			{ ...base, availability: false },
			{ ...base, unverified: 'sim' }
		];
		for (const file of malformed) {
			expect(() => normalizeCatalog({ complete: true, nodes: [], loose_files: [file] })).toThrow('Resposta inválida do servidor');
		}
		// The same holds for a file nested in a canonical node.
		expect(() => normalizeCatalog({ complete: true, nodes: [{ title: 'C', path: 'c', role: 'category', files: [{ ...base, media_id: 1 }], loose_files: [], children: [] }] })).toThrow('Resposta inválida do servidor');
	});
	it('keeps a file whose optional fields are present and valid', () => {
		const catalog = normalizeCatalog({ complete: true, nodes: [], loose_files: [{ name: 'a.pdf', path: 'a.pdf', size: 5, media_id: 'm1', kind: 'material', availability: 'missing', unverified: true }] });
		expect(catalog.looseFiles[0]).toEqual({ name: 'a.pdf', path: 'a.pdf', size: 5, mediaId: 'm1', kind: 'material', availability: 'missing', unverified: true });
	});
	it('rejects a fractional, negative or unsafe file size', () => {
		const base = { media_id: 'm1', name: 'a.pdf', path: 'a.pdf' };
		for (const size of [1.5, -1, Number.MAX_SAFE_INTEGER + 1, Number.NaN]) {
			expect(() => normalizeCatalog({ complete: true, nodes: [], loose_files: [{ ...base, size }] })).toThrow('Resposta inválida do servidor');
		}
	});
	it('rejects an unknown catalog shape with a controlled error', () => expect(() => normalizeCatalog({ nope: true })).toThrow('Resposta inválida do servidor'));
	it('normalizes a study progress record with optional timestamp', () => {
		expect(normalizeStudyProgress({ media_id: 'm1', position_seconds: 42, completed: false, updated_at: 1234567890, recorded: true })).toEqual({ mediaId: 'm1', positionSeconds: 42, completed: false, updatedAt: 1234567890, recorded: true });
		expect(normalizeStudyProgress({ media_id: 'm2', position_seconds: 0, completed: true, recorded: true })).toEqual({ mediaId: 'm2', positionSeconds: 0, completed: true, updatedAt: null, recorded: true });
		expect(() => normalizeStudyProgress({ media_id: 'm3', position_seconds: 'zero', completed: true, recorded: true })).toThrow('Resposta inválida do servidor');
	});
	it('normalizes a timestamp bookmark and refuses invalid positions or labels', () => {
		expect(normalizeBookmark({ bookmark_id: 'b1', media_id: 'm1', position_seconds: 42, label: 'Key idea', created_at: 10 })).toEqual({ bookmarkId: 'b1', mediaId: 'm1', positionSeconds: 42, label: 'Key idea', createdAt: 10 });
		expect(() => normalizeBookmark({ bookmark_id: 'b1', media_id: 'm1', position_seconds: -1, label: 'x', created_at: 10 })).toThrow('Resposta inválida do servidor');
		expect(() => normalizeBookmark({ bookmark_id: 'b1', media_id: 'm1', position_seconds: 1, label: '   ', created_at: 10 })).toThrow('Resposta inválida do servidor');
		expect(() => normalizeBookmark({ bookmark_id: 'b1', media_id: 'm1', position_seconds: 1, label: 'a'.repeat(201), created_at: 10 })).toThrow('Resposta inválida do servidor');
	});

	it('validates grouped search results and keeps snippets as text', () => {
		const results = normalizeSearchResults({
			notes: [{ note_id: 'n1', media_id: 'm1', course_id: 'c1', course_title: 'Rust', lesson_path: 'r/own.mp4', lesson_title: 'Ownership', position_seconds: 75, updated_at: 10, snippet: 'the <mark>borrow</mark> checker' }],
			courses: [{ course_id: 'c1', title: 'Rust' }],
			lessons: [{ course_id: 'c1', course_title: 'Rust', media_id: 'm1', path: 'r/own.mp4', title: 'Ownership' }]
		});
		expect(results.notes[0]).toMatchObject({ noteId: 'n1', lessonPath: 'r/own.mp4', positionSeconds: 75, snippet: 'the <mark>borrow</mark> checker' });
		expect(results.courses).toEqual([{ courseId: 'c1', title: 'Rust' }]);
		expect(results.lessons[0].path).toBe('r/own.mp4');
		expect(results.subtitles).toEqual([]);
		expect(() => normalizeSearchResults({ notes: 'nope' })).toThrow('Resposta inválida do servidor');
		expect(() => normalizeSearchResults({ notes: [{ note_id: 'n1' }] })).toThrow('Resposta inválida do servidor');
	});
	it('normalizes subtitle search results and rejects malformed subtitle payloads', () => {
		const valid = { cue_id: 7, media_id: 'm1', course_id: 'c1', course_title: 'Rust', lesson_path: 'r/own.mp4', lesson_title: 'Ownership', subtitle_name: 'own.en.vtt', start_ms: 4000, end_ms: 7500, snippet: 'the <mark>borrow</mark> checker' };
		const results = normalizeSearchResults({ notes: [], courses: [], lessons: [], subtitles: [valid] });
		expect(results.subtitles).toEqual([{ cueId: 7, mediaId: 'm1', courseId: 'c1', courseTitle: 'Rust', lessonPath: 'r/own.mp4', lessonTitle: 'Ownership', subtitleName: 'own.en.vtt', startMs: 4000, endMs: 7500, snippet: 'the <mark>borrow</mark> checker' }]);
		for (const subtitles of [null, 'nope', {}, [null], [{}], [{ ...valid, cue_id: -1 }], [{ ...valid, cue_id: 1.5 }], [{ ...valid, cue_id: '7' }], [{ ...valid, media_id: 1 }], [{ ...valid, course_id: 1 }], [{ ...valid, course_title: 1 }], [{ ...valid, lesson_path: 1 }], [{ ...valid, lesson_title: 1 }], [{ ...valid, start_ms: -1 }], [{ ...valid, start_ms: 1.5 }], [{ ...valid, end_ms: '4000' }], [{ ...valid, snippet: 1 }]]) {
			expect(() => normalizeSearchResults({ notes: [], courses: [], lessons: [], subtitles })).toThrow('Resposta inválida do servidor');
		}
	});
	it('normalizes a recent study list', () => {
		const recent = normalizeRecentStudy({ items: [{ media_id: 'm1', position_seconds: 10, completed: false, recorded: true }] });
		expect(recent.items).toHaveLength(1);
		expect(recent.items[0].mediaId).toBe('m1');
	});
	it('normalizes a study state page and rejects a malformed cursor', () => {
		const item = { media_id: 'm1', position_seconds: 10, completed: true, recorded: true };
		expect(normalizeStudyState({ items: [item], next_cursor: '5.m1' })).toMatchObject({ nextCursor: '5.m1', items: [{ mediaId: 'm1' }] });
		expect(normalizeStudyState({ items: [item] }).nextCursor).toBeNull();
		expect(() => normalizeStudyState({ items: [item], next_cursor: 7 })).toThrow();
	});
	it('normalizes a study summary with a seven-day week', () => {
		const days = ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25'].map((day, index) => ({ day, active: index < 3 }));
		const summary = normalizeStudySummary({ current_streak: 3, longest_streak: 9, today: '2026-10-21', today_active: true, at_risk: false, week_active_days: 3, completed_lessons: 12, days });
		expect(summary).toMatchObject({ currentStreak: 3, longestStreak: 9, today: '2026-10-21', todayActive: true, atRisk: false, weekActiveDays: 3, completedLessons: 12 });
		expect(summary.days).toHaveLength(7);
		expect(() => normalizeStudySummary({ current_streak: 3, longest_streak: 9, today: '2026-10-21', today_active: true, at_risk: false, week_active_days: 3, days: days.slice(0, 6) })).toThrow('Resposta inválida do servidor');
	});
	it('reads the study summary from the HTTP endpoint', async () => {
		const days = ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25'].map((day) => ({ day, active: false }));
		const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ current_streak: 0, longest_streak: 0, today: '2026-10-25', today_active: false, at_risk: false, week_active_days: 0, completed_lessons: 0, days }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(new HttpTransport().studySummary()).resolves.toMatchObject({ currentStreak: 0, today: '2026-10-25' });
		expect(fetchMock).toHaveBeenCalledWith('/api/study/summary');
		vi.unstubAllGlobals();
	});
	it('normalizes persisted focus sessions, focus summaries and nested rewards strictly', () => {
		const session = normalizeFocusSession({ id: 'session-1', kind: 'focus', planned_seconds: 1500, actual_seconds: 1500, completed: true, started_at: 100, ended_at: 1600 });
		expect(session).toEqual({ id: 'session-1', kind: 'focus', plannedSeconds: 1500, actualSeconds: 1500, completed: true, startedAt: 100, endedAt: 1600 });
		const days = ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01'].map((day) => ({ day, minutes: 0, sessions: 0 }));
		const focus = normalizeFocusSummary({ today_minutes: 0, week_minutes: 0, week_sessions: 0, total_minutes: 25, total_sessions: 1, completion_rate: 100, best_day: null, days });
		expect(focus).toMatchObject({ totalMinutes: 25, totalSessions: 1, completionRate: 100 });
		expect(focus.days[0]).toEqual({ day: '2026-10-26', minutes: 0, sessions: 0 });
		const studyDays = days.map(({ day }) => ({ day, active: false }));
		const rewards = normalizeRewardSummary({ xp: 20, completed_lessons: 0, weekly_goal: 3, missions: [{ id: 'lesson', progress: 0, target: 1, claimed: false }], study: { current_streak: 0, longest_streak: 0, today: '2026-10-26', today_active: false, at_risk: false, week_active_days: 0, completed_lessons: 0, days: studyDays } });
		expect(rewards).toMatchObject({ xp: 20, weeklyGoal: 3, missions: [{ id: 'lesson', progress: 0, target: 1, claimed: false }], study: { completedLessons: 0 } });
		expect(() => normalizeFocusSession({ ...session, kind: 'other' })).toThrow('Resposta inválida do servidor');
		expect(() => normalizeFocusSession({ id: 'session-1', kind: 'focus', planned_seconds: 1500, actual_seconds: 1501, completed: true, started_at: 100, ended_at: 1600 })).toThrow('Resposta inválida do servidor');
		expect(() => normalizeFocusSession({ id: 'session-1', kind: 'focus', planned_seconds: 1500, actual_seconds: 2, completed: false, started_at: 100, ended_at: 101 })).toThrow('Resposta inválida do servidor');
		expect(() => normalizeRewardSummary({ xp: -1 })).toThrow('Resposta inválida do servidor');
	});
	it('uses the persisted focus and reward endpoints with idempotent payloads', async () => {
		const payload = { id: 'session-1', kind: 'focus', planned_seconds: 1500, actual_seconds: 1500, completed: true, started_at: 100, ended_at: 1600 };
		const response = { ...payload };
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(new Response(JSON.stringify(response), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ weekly_goal: 5 }), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ claimed: true }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		const transport = new HttpTransport();
		await expect(transport.recordFocusSession({ id: 'session-1', kind: 'focus', plannedSeconds: 1500, actualSeconds: 1500, completed: true, startedAt: 100, endedAt: 1600 })).resolves.toMatchObject({ id: 'session-1', actualSeconds: 1500 });
		await expect(transport.setWeeklyGoal(5)).resolves.toBe(5);
		await expect(transport.claimDailyMission('lesson')).resolves.toBe(true);
		expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/focus/sessions', '/api/rewards/weekly-goal', '/api/rewards/missions/lesson/claim']);
		expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: JSON.stringify(payload) });
		expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: 'PUT', body: JSON.stringify({ weekly_goal: 5 }) });
		vi.unstubAllGlobals();
	});
	it('exposes terminal focus-session errors by type', async () => {
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(new Response(null, { status: 409 }))
			.mockResolvedValueOnce(new Response(null, { status: 422 }));
		vi.stubGlobal('fetch', fetchMock);
		const transport = new HttpTransport();
		const session = { id: 'session-1', kind: 'focus' as const, plannedSeconds: 1500, actualSeconds: 1500, completed: true, startedAt: 100, endedAt: 1600 };
		await expect(transport.recordFocusSession(session)).rejects.toBeInstanceOf(FocusSessionConflict);
		await expect(transport.recordFocusSession(session)).rejects.toBeInstanceOf(InvalidFocusSession);
		vi.unstubAllGlobals();
	});
	it('reads study progress from the HTTP endpoint', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ media_id: 'm1', position_seconds: 42, completed: false, recorded: true }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		const progress = await new HttpTransport().studyProgress('m1');
		expect(fetchMock).toHaveBeenCalledWith('/api/study/progress?media_id=m1', expect.anything());
		expect(progress).toMatchObject({ mediaId: 'm1', positionSeconds: 42, completed: false, recorded: true });
		vi.unstubAllGlobals();
	});
	it('gives up on a study progress read that hangs for five seconds', async () => {
		const timer = new AbortController();
		const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal);
		vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
			init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
		})));
		try {
			const read = new HttpTransport().studyProgress('m1');
			expect(timeout).toHaveBeenCalledWith(5000);
			timer.abort(new DOMException('timed out', 'TimeoutError'));
			await expect(read).rejects.toThrow('timed out');
		} finally {
			timeout.mockRestore();
			vi.unstubAllGlobals();
		}
	});
	it('records position and completion through the HTTP endpoints', async () => {
		const fetchMock = vi.fn().mockImplementation(() => new Response(JSON.stringify({ media_id: 'm1', position_seconds: 90, completed: true, recorded: true }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(new HttpTransport().recordPosition('m1', 90)).resolves.toMatchObject({ positionSeconds: 90, completed: true });
		expect(fetchMock).toHaveBeenCalledWith('/api/study/position', expect.objectContaining({ method: 'POST', body: JSON.stringify({ media_id: 'm1', position_seconds: 90 }) }));
		fetchMock.mockClear();
		await expect(new HttpTransport().setCompleted('m1', false)).resolves.toMatchObject({ mediaId: 'm1', recorded: true });
		expect(fetchMock).toHaveBeenCalledWith('/api/study/completed', expect.objectContaining({ method: 'POST', body: JSON.stringify({ media_id: 'm1', completed: false }) }));
		vi.unstubAllGlobals();
	});
	it('loads recent study history from the HTTP endpoint', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [{ media_id: 'm1', position_seconds: 7, completed: false, recorded: true }] }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		const recent = await new HttpTransport().recentStudy(5);
		expect(fetchMock).toHaveBeenCalledWith('/api/study/recent?limit=5');
		expect(recent.items[0].mediaId).toBe('m1');
		vi.unstubAllGlobals();
	});
	it('pages the complete study state over HTTP with an opaque cursor', async () => {
		const body = JSON.stringify({ items: [{ media_id: 'm1', position_seconds: 7, completed: true, recorded: true }], next_cursor: '9.m1' });
		const fetchMock = vi.fn().mockImplementation(async () => new Response(body, { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		const page = await new HttpTransport().studyState('3.m0', 500);
		expect(fetchMock).toHaveBeenCalledWith('/api/study/state?limit=500&cursor=3.m0');
		expect(page).toMatchObject({ nextCursor: '9.m1', items: [{ mediaId: 'm1', completed: true }] });
		await new HttpTransport().studyState();
		expect(fetchMock).toHaveBeenLastCalledWith('/api/study/state');
		vi.unstubAllGlobals();
	});
	it('reports study endpoints as unavailable when the server returns 404', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response('404 page not found', { status: 404 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(new HttpTransport().recentStudy()).rejects.toMatchObject({ message: 'Estudo não disponível neste servidor.', code: STUDY_NOT_AVAILABLE });
		vi.unstubAllGlobals();
	});
	it('builds the manual cover URL from the course identity and its version on HTTP', () => {
		const transport = new HttpTransport();
		expect(transport.coverUrl('course-1', 1_760_000_000)).toBe('/api/courses/course-1/cover?v=1760000000');
		expect(transport.coverUrl('curso um', 42)).toBe('/api/courses/curso%20um/cover?v=42');
		// Without a published cover there is no manual URL: the interface falls to the thumbnail or the cover
		// generated from the title instead of pointing at an image that does not exist.
		expect(transport.coverUrl('course-1')).toBeNull();
		expect(transport.coverUrl('course-1', null)).toBeNull();
	});
	it('uploads the chosen cover to the admin endpoint as raw bytes', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ cover_version: 1_760_000_000 }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'capa.png', { type: 'image/png' });

		await new HttpTransport().importCourseCover('course one', file);

		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/admin/courses/course%20one/cover');
		expect(init.method).toBe('PUT');
		// The body is the raw file: the type is decided by the initial bytes on the server, so the
		// client neither negotiates nor declares a format.
		expect(init.body).toBe(file);
		vi.unstubAllGlobals();
	});
	it('maps the stable cover upload failures to actionable messages', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const file = new File([new Uint8Array([0x89])], 'capa.png', { type: 'image/png' });

		for (const [status, message] of [[413, 'A imagem é maior que 4 MiB.'], [415, 'A capa precisa ser PNG, JPEG ou WebP.'], [404, 'Curso não encontrado.'], [503, 'O servidor está ocupado; tente de novo em instantes.'], [500, 'Não foi possível salvar a capa do curso.'], [403, 'Troque sua senha temporária em Ajustes antes de continuar.']] as const) {
			fetchMock.mockResolvedValue(new Response(null, { status }));
			await expect(new HttpTransport().importCourseCover('course-1', file)).rejects.toThrow(message);
		}
		vi.unstubAllGlobals();
	});
	it('refuses a missing or oversized cover before touching the network', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		await expect(new HttpTransport().importCourseCover('course-1')).rejects.toThrow('Escolha uma imagem para a capa.');
		const oversized = new File([new Uint8Array(1)], 'grande.png', { type: 'image/png' });
		Object.defineProperty(oversized, 'size', { value: MAX_COVER_BYTES + 1 });
		await expect(new HttpTransport().importCourseCover('course-1', oversized)).rejects.toThrow('A imagem é maior que 4 MiB.');
		expect(fetchMock).not.toHaveBeenCalled();
		vi.unstubAllGlobals();
	});
	it('removes the cover and reports the server flag', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ removed: true }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);

		await expect(new HttpTransport().removeCourseCover('course one')).resolves.toBe(true);
		expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/courses/course%20one/cover', { method: 'DELETE' });

		fetchMock.mockResolvedValue(new Response(JSON.stringify({ removed: false }), { status: 200 }));
		await expect(new HttpTransport().removeCourseCover('course one')).resolves.toBe(false);

		// A response without a JSON body cannot be mistaken for a completed removal.
		fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
		await expect(new HttpTransport().removeCourseCover('course one')).resolves.toBe(false);

		fetchMock.mockResolvedValue(new Response(null, { status: 403 }));
		await expect(new HttpTransport().removeCourseCover('course one')).rejects.toThrow('Troque sua senha temporária em Ajustes antes de continuar.');
		fetchMock.mockResolvedValue(new Response(null, { status: 404 }));
		await expect(new HttpTransport().removeCourseCover('course one')).rejects.toThrow('Curso não encontrado.');
		vi.unstubAllGlobals();
	});
	it('normalizes the cover version exposed for a course node', () => {
		const catalog = normalizeCatalog({ complete: true, loose_files: [], nodes: [{ title: 'Curso', path: '', role: 'course', course_id: 'course-1', cover_version: 1_760_000_000, files: [], loose_files: [], children: [] }] });
		expect(catalog.nodes[0].coverVersion).toBe(1_760_000_000);
		// A course without a cover does not declare the field.
		const without = normalizeCatalog({ complete: true, loose_files: [], nodes: [{ title: 'Curso', path: '', role: 'course', course_id: 'course-1', files: [], loose_files: [], children: [] }] });
		expect(without.nodes[0].coverVersion).toBeUndefined();
		// A present value must be a non-negative whole Unix second.
		for (const cover_version of [-1, 1.5, '1760000000', Number.MAX_SAFE_INTEGER + 1, null]) {
			expect(() => normalizeCatalog({ complete: true, loose_files: [], nodes: [{ title: 'Curso', path: '', role: 'course', course_id: 'course-1', cover_version, files: [], loose_files: [], children: [] }] })).toThrow('Resposta inválida do servidor');
		}
	});
	it('normalizes the source folder exposed for a course node', () => {
		const catalog = normalizeCatalog({
			complete: true,
			loose_files: [],
			nodes: [{ title: 'Curso', path: '', role: 'course', course_id: 'course-1', source_folder: 'Meus Cursos', files: [], loose_files: [], children: [] }]
		});
		expect(catalog.nodes[0].sourceFolder).toBe('Meus Cursos');

		const without = normalizeCatalog({
			complete: true,
			loose_files: [],
			nodes: [{ title: 'Curso', path: '', role: 'course', course_id: 'course-1', files: [], loose_files: [], children: [] }]
		});
		expect(without.nodes[0].sourceFolder).toBeUndefined();

		expect(() => normalizeCatalog({
			complete: true,
			loose_files: [],
			nodes: [{ title: 'Curso', path: '', role: 'course', course_id: 'course-1', source_folder: 123, files: [], loose_files: [], children: [] }]
		})).toThrow('Resposta inválida do servidor');
	});
	it('normalizes the update status and keeps a nullable error', () => {
		expect(normalizeUpdateStatus({ current: '0.3.0', enabled: true, available: true, latest: '0.4.0', releasedAt: '2026-10-17T12:00:00Z', url: 'https://github.com/AndersonTavares0/LearnVault/releases/tag/v0.4.0', changelog: null, checkedAt: '1760702400', error: null })).toEqual({
			current: '0.3.0', enabled: true, available: true, latest: '0.4.0', releasedAt: '2026-10-17T12:00:00Z', url: 'https://github.com/AndersonTavares0/LearnVault/releases/tag/v0.4.0', changelog: null, checkedAt: '1760702400', error: null
		});
		// A failure arrives as 200 with `error` filled in and no new version.
		expect(normalizeUpdateStatus({ current: '0.3.0', enabled: true, available: false, latest: null, releasedAt: null, url: null, checkedAt: null, error: 'não foi possível contatar o GitHub' })).toMatchObject({ available: false, latest: null, error: 'não foi possível contatar o GitHub' });
		// A present field of the wrong type is refused instead of leaking into the interface.
		expect(() => normalizeUpdateStatus({ current: '0.3.0', enabled: true, available: false, latest: 42 })).toThrow('Resposta inválida do servidor');
		expect(() => normalizeUpdateStatus({ current: 0.3, enabled: true, available: false })).toThrow('Resposta inválida do servidor');
		expect(() => normalizeUpdateStatus(null)).toThrow('Resposta inválida do servidor');
	});
	it('checks the update endpoint and only forces a fresh check when asked', async () => {
		const fetchMock = vi.fn().mockImplementation(() => new Response(JSON.stringify({ current: '0.3.0', enabled: true, available: false, latest: null, releasedAt: null, url: null, checkedAt: '1', error: null }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(new HttpTransport().checkUpdate()).resolves.toMatchObject({ current: '0.3.0', enabled: true, available: false });
		expect(fetchMock).toHaveBeenLastCalledWith('/api/update');
		await new HttpTransport().checkUpdate(true);
		expect(fetchMock).toHaveBeenLastCalledWith('/api/update?force=1');
		vi.unstubAllGlobals();
	});
	it('maps a rejected update check to an actionable message', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 403 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(new HttpTransport().checkUpdate()).rejects.toThrow('Troque sua senha temporária em Ajustes antes de continuar.');
		vi.unstubAllGlobals();
	});
	it('performs study notes CRUD operations over HTTP', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);

		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ note_id: 'n1', media_id: 'm1', position_seconds: 45, content: 'Nota de teste', created_at: 100, updated_at: 100 }] }), { status: 200 }));
		const notes = await new HttpTransport().listNotes('m1');
		expect(fetchMock).toHaveBeenCalledWith('/api/study/notes?media_id=m1');
		expect(notes).toHaveLength(1);
		expect(notes[0].noteId).toBe('n1');
		expect(notes[0].positionSeconds).toBe(45);

		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ note_id: 'n2', media_id: 'm1', position_seconds: 60, content: 'Nova nota', created_at: 101, updated_at: 101 }), { status: 201 }));
		const created = await new HttpTransport().createNote('m1', 60, 'Nova nota');
		expect(created.noteId).toBe('n2');
		expect(created.content).toBe('Nova nota');

		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ note_id: 'n2', media_id: 'm1', position_seconds: 60, content: 'Nota editada', created_at: 101, updated_at: 102 }), { status: 200 }));
		const updated = await new HttpTransport().updateNote('n2', 'Nota editada');
		expect(updated.content).toBe('Nota editada');

		fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
		await expect(new HttpTransport().deleteNote('n2')).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenLastCalledWith('/api/study/notes/n2', { method: 'DELETE' });

		// Global listing without mediaId
		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ note_id: 'n1', media_id: 'm1', relative_path: 'curso/aula.mp4', position_seconds: 45, content: 'Nota global', created_at: 100, updated_at: 100 }] }), { status: 200 }));
		const allNotes = await new HttpTransport().listNotes();
		expect(fetchMock).toHaveBeenCalledWith('/api/study/notes');
		expect(allNotes).toHaveLength(1);
		expect(allNotes[0].relativePath).toBe('curso/aula.mp4');

		vi.unstubAllGlobals();
	});

	it('handles focus sessions list and avatar operations over HTTP', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);

		// listFocusSessions
		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ id: 'f1', kind: 'focus', planned_seconds: 1500, actual_seconds: 1500, completed: true, started_at: 100, ended_at: 1600 }] }), { status: 200 }));
		const sessions = await new HttpTransport().listFocusSessions(50);
		expect(fetchMock).toHaveBeenCalledWith('/api/focus/sessions?limit=50');
		expect(sessions).toHaveLength(1);
		expect(sessions[0].completed).toBe(true);

		// userAvatarUrl
		const transport = new HttpTransport();
		expect(transport.userAvatarUrl()).toBe('/api/user/avatar');
		expect(transport.userAvatarUrl(12345)).toBe('/api/user/avatar?v=12345');
		expect(transport.userAvatarUrl(null, 'u1')).toBe('/api/user/avatar?u=u1');
		expect(transport.userAvatarUrl(12345, 'u1')).toBe('/api/user/avatar?u=u1&v=12345');

		// uploadUserAvatar
		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ version: 999 }), { status: 200 }));
		const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
		const result = await transport.uploadUserAvatar(blob);
		expect(result.version).toBe(999);
		expect(fetchMock).toHaveBeenCalledWith('/api/user/avatar', expect.objectContaining({ method: 'PUT' }));

		// deleteUserAvatar
		fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
		await expect(transport.deleteUserAvatar()).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledWith('/api/user/avatar', { method: 'DELETE' });

		vi.unstubAllGlobals();
	});
});

describe('desktop transport over IPC', () => {
	beforeEach(() => { vi.mocked(invoke).mockReset(); });

	it('loads the catalog through the desktop_catalog command without touching fetch', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		vi.mocked(invoke).mockResolvedValue({
			complete: true,
			loose_files: [],
			categories: [{ title: 'Curso', path: 'cat', role: 'category', files: [], loose_files: [], children: [] }]
		});

		const catalog = await new DesktopTransport().catalog();

		expect(invoke).toHaveBeenCalledWith('desktop_catalog');
		expect(fetchMock).not.toHaveBeenCalled();
		expect(catalog.nodes[0].role).toBe('category');
		expect(catalog.nodes[0].title).toBe('Curso');
		vi.unstubAllGlobals();
	});

	it('prefers canonical nodes over the legacy categories field in the desktop payload', async () => {
		// `desktop_catalog` now also returns `nodes` and `categories`; the SPA uses
		// `nodes` and ignores the legacy tree when it is present.
		vi.mocked(invoke).mockResolvedValue({
			complete: true,
			loose_files: [],
			nodes: [{ title: 'Nós', path: 'cat', role: 'category', files: [], loose_files: [], children: [] }],
			categories: [{ title: 'Categorias', path: 'cat', role: 'category', files: [], loose_files: [], children: [] }]
		});

		const catalog = await new DesktopTransport().catalog();

		expect(catalog.nodes.map((node) => node.title)).toEqual(['Nós']);
	});

	it('maps a known IPC code to its stable sanitized message, ignoring arbitrary text', async () => {
		vi.mocked(invoke).mockRejectedValue({ code: 'catalog_unavailable', message: 'mensagem arbitrária em /mnt/cursos' });
		await expect(new DesktopTransport().catalog()).rejects.toThrow('catálogo indisponível');
	});

	it('falls back to a stable message for an unknown or missing IPC code', async () => {
		vi.mocked(invoke).mockRejectedValue({ code: 'algo_desconhecido', message: 'CAMINHO privado /mnt/cursos' });
		await expect(new DesktopTransport().catalog()).rejects.toThrow('Não foi possível carregar o catálogo.');
		vi.mocked(invoke).mockRejectedValue({ message: 'sem código /etc/shadow' });
		await expect(new DesktopTransport().catalog()).rejects.toThrow('Não foi possível carregar o catálogo.');
	});

	it('keeps credential changes unimplemented on the desktop', async () => {
		const desktop: Transport = new DesktopTransport();
		await expect(desktop.updateCredentials('u', 'senha')).rejects.toThrow('ainda não implementado');
	});

	it('reads study progress through the desktop IPC command without touching fetch', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		vi.mocked(invoke).mockResolvedValue({ media_id: 'm1', position_seconds: 42, completed: true, updated_at: 1234567890, recorded: true });

		const progress = await new DesktopTransport().studyProgress('m1');

		expect(invoke).toHaveBeenCalledWith('desktop_study_progress', { mediaId: 'm1' });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(progress).toEqual({ mediaId: 'm1', positionSeconds: 42, completed: true, updatedAt: 1234567890, recorded: true });
		vi.unstubAllGlobals();
	});

	it('normalizes an absent desktop progress record as not recorded', async () => {
		// A known media without progress answers with the neutral state, without an error.
		vi.mocked(invoke).mockResolvedValue({ media_id: 'm1', position_seconds: 0, completed: false, updated_at: null, recorded: false });

		await expect(new DesktopTransport().studyProgress('m1')).resolves.toEqual({ mediaId: 'm1', positionSeconds: 0, completed: false, updatedAt: null, recorded: false });
	});

	it('records position and completion through the desktop IPC commands', async () => {
		vi.mocked(invoke).mockResolvedValue({ media_id: 'm1', position_seconds: 90, completed: false, updated_at: 10, recorded: true });

		await expect(new DesktopTransport().recordPosition('m1', 90)).resolves.toMatchObject({ mediaId: 'm1', positionSeconds: 90 });
		expect(invoke).toHaveBeenCalledWith('desktop_record_position', { mediaId: 'm1', positionSeconds: 90 });

		vi.mocked(invoke).mockResolvedValue({ media_id: 'm1', position_seconds: 90, completed: true, updated_at: 11, recorded: true });
		await expect(new DesktopTransport().setCompleted('m1', true)).resolves.toMatchObject({ mediaId: 'm1', completed: true });
		expect(invoke).toHaveBeenCalledWith('desktop_set_completed', { mediaId: 'm1', completed: true });
	});

	it('sends persisted focus sessions as one structured desktop IPC argument', async () => {
		const session = { id: 'session-1', kind: 'focus' as const, plannedSeconds: 1500, actualSeconds: 1500, completed: true, startedAt: 100, endedAt: 1600 };
		vi.mocked(invoke).mockResolvedValue({ id: session.id, kind: session.kind, planned_seconds: 1500, actual_seconds: 1500, completed: true, started_at: 100, ended_at: 1600 });

		await expect(new DesktopTransport().recordFocusSession(session)).resolves.toMatchObject({ id: session.id, actualSeconds: 1500 });
		expect(invoke).toHaveBeenCalledWith('desktop_record_focus_session', { session });
	});

	it('never sends an owner or a path to the study commands', async () => {
		// The owner is fixed in Rust: the webview only sends the media's data. No argument may
		// carry `owner`/`ownerId`, a path or a library.
		vi.mocked(invoke).mockResolvedValue({ media_id: 'm1', position_seconds: 1, completed: false, updated_at: 2, recorded: true });
		const desktop = new DesktopTransport();

		await desktop.studyProgress('m1');
		await desktop.recordPosition('m1', 1);
		await desktop.setCompleted('m1', false);
		vi.mocked(invoke).mockResolvedValue({ items: [] });
		await desktop.recentStudy(3);

		const calls = vi.mocked(invoke).mock.calls;
		expect(calls.map((call) => call[0])).toEqual(['desktop_study_progress', 'desktop_record_position', 'desktop_set_completed', 'desktop_recent_study']);
		const allowedKeys = [['mediaId'], ['mediaId', 'positionSeconds'], ['completed', 'mediaId'], ['limit']];
		calls.forEach(([, args], index) => {
			expect(Object.keys(args as object).sort()).toEqual([...allowedKeys[index]].sort());
			expect(JSON.stringify(args)).not.toContain('/');
		});
	});

	it('loads the recent history through the desktop IPC command with and without a limit', async () => {
		vi.mocked(invoke).mockResolvedValue({ items: [{ media_id: 'm1', position_seconds: 7, completed: false, updated_at: 9, recorded: true }] });

		const recent = await new DesktopTransport().recentStudy(6);

		expect(invoke).toHaveBeenCalledWith('desktop_recent_study', { limit: 6 });
		expect(recent.items[0]).toMatchObject({ mediaId: 'm1', positionSeconds: 7, recorded: true });

		vi.mocked(invoke).mockResolvedValue({ items: [] });
		await expect(new DesktopTransport().recentStudy()).resolves.toEqual({ items: [] });
		expect(invoke).toHaveBeenLastCalledWith('desktop_recent_study', {});
	});

	it('pages the complete study state through the desktop IPC command', async () => {
		vi.mocked(invoke).mockResolvedValue({ items: [{ media_id: 'm1', position_seconds: 7, completed: false, updated_at: 9, recorded: true }], next_cursor: '9.m1' });
		await expect(new DesktopTransport().studyState('3.m0', 500)).resolves.toMatchObject({ nextCursor: '9.m1', items: [{ mediaId: 'm1' }] });
		expect(invoke).toHaveBeenCalledWith('desktop_study_state', { limit: 500, cursor: '3.m0' });
		vi.mocked(invoke).mockResolvedValue({ items: [], next_cursor: null });
		await new DesktopTransport().studyState();
		expect(invoke).toHaveBeenLastCalledWith('desktop_study_state', {});
	});

	it('persists playback preferences through the desktop IPC using percentages', async () => {
		vi.mocked(invoke).mockResolvedValue({ video_speed: 125, audio_speed: 100, subtitle_language: 'pt-BR', updated_at: 10 });

		const saved = await new DesktopTransport().savePlaybackPreferences({ videoSpeed: 1.25, audioSpeed: 1, subtitleLanguage: 'pt-BR' });

		expect(invoke).toHaveBeenCalledWith('desktop_save_playback_preferences', { videoSpeed: 125, audioSpeed: 100, subtitleLanguage: 'pt-BR' });
		expect(saved).toEqual({ videoSpeed: 1.25, audioSpeed: 1, subtitleLanguage: 'pt-BR' });

		vi.mocked(invoke).mockResolvedValue({ video_speed: 100, audio_speed: 100, subtitle_language: '', updated_at: 11 });
		await expect(new DesktopTransport().getPlaybackPreferences()).resolves.toEqual({ videoSpeed: 1, audioSpeed: 1, subtitleLanguage: '' });
		expect(invoke).toHaveBeenLastCalledWith('desktop_playback_preferences');
	});

	it.each([
		['en', 'Opening media in the system player is unavailable in Flatpak.'],
		['pt-BR', 'Não é possível abrir a mídia no player do sistema no Flatpak.']
	] as const)('translates the Flatpak system player error (%s)', async (locale, message) => {
		setLocale(locale);
		vi.mocked(invoke).mockRejectedValueOnce({ code: 'system_player_unavailable', message: 'system_player_unavailable' });

		await expect(new DesktopTransport().openInSystemPlayer({ name: 'lesson.mp4', path: 'lesson.mp4', size: 1, mediaId: 'm1' })).rejects.toMatchObject({ message });
		expect(invoke).toHaveBeenLastCalledWith('desktop_open_in_system_player', { mediaId: 'm1' });
	});

	it('maps each stable desktop study error code to a sanitized message', async () => {
		const desktop: Transport = new DesktopTransport();

		vi.mocked(invoke).mockRejectedValue({ code: 'media_not_found', message: '/mnt/cursos secretos/aula.mp4' });
		await expect(desktop.studyProgress('m1')).rejects.toThrow('Mídia não encontrada.');
		await expect(desktop.recordPosition('m1', 1)).rejects.toThrow('Mídia não encontrada.');
		await expect(desktop.setCompleted('m1', true)).rejects.toThrow('Mídia não encontrada.');

		vi.mocked(invoke).mockRejectedValue({ code: 'invalid_position', message: 'posição -1 em /mnt/cursos' });
		await expect(desktop.recordPosition('m1', -1)).rejects.toThrow('Posição inválida.');

		vi.mocked(invoke).mockRejectedValue({ code: 'study_unavailable', message: 'falha em C:\\segredo\\cursos' });
		await expect(desktop.studyProgress('m1')).rejects.toThrow('Não foi possível sincronizar o progresso de estudo.');
		await expect(desktop.recentStudy(2)).rejects.toThrow('Não foi possível sincronizar o progresso de estudo.');

		vi.mocked(invoke).mockRejectedValue({ code: 'database_unavailable', message: 'banco em C:\\segredo' });
		await expect(desktop.recordPosition('m1', 1)).rejects.toThrow('banco de dados local indisponível');
	});

	it('falls back to a stable message for an unknown desktop study error', async () => {
		const desktop: Transport = new DesktopTransport();

		vi.mocked(invoke).mockRejectedValue({ code: 'algo_desconhecido', message: 'CAMINHO privado /mnt/cursos' });
		await expect(desktop.studyProgress('m1')).rejects.toThrow('Não foi possível ler o progresso.');
		await expect(desktop.recordPosition('m1', 1)).rejects.toThrow('Não foi possível salvar o progresso.');
		await expect(desktop.setCompleted('m1', true)).rejects.toThrow('Não foi possível atualizar a conclusão.');
		await expect(desktop.recentStudy()).rejects.toThrow('Não foi possível carregar o histórico de estudo.');

		vi.mocked(invoke).mockRejectedValue({ message: 'sem código /etc/shadow' });
		await expect(desktop.studyProgress('m1')).rejects.toThrow('Não foi possível ler o progresso.');
	});

	it('does not trust a malformed desktop study payload', async () => {
		// As in the catalog, a payload outside the contract falls to the call's sanitized
		// message: nothing of the received content reaches the interface.
		vi.mocked(invoke).mockResolvedValue({ media_id: 'm1', position_seconds: 'zero', completed: false, recorded: true });
		await expect(new DesktopTransport().studyProgress('m1')).rejects.toThrow('Não foi possível ler o progresso.');
	});

	it('manages study notes over desktop IPC with sanitized error handling', async () => {
		const desktop = new DesktopTransport();

		// listNotes with mediaId
		vi.mocked(invoke).mockResolvedValueOnce([
			{ note_id: 'n1', media_id: 'm1', position_seconds: 45, content: 'Nota desktop', created_at: 100, updated_at: 100 }
		]);
		const notes = await desktop.listNotes('m1');
		expect(invoke).toHaveBeenCalledWith('desktop_list_notes', { mediaId: 'm1' });
		expect(notes).toHaveLength(1);
		expect(notes[0].noteId).toBe('n1');
		expect(notes[0].positionSeconds).toBe(45);

		// listNotes without mediaId (global)
		vi.mocked(invoke).mockResolvedValueOnce([
			{ note_id: 'n2', media_id: 'm2', relative_path: 'curso/aula.mp4', position_seconds: 12, content: 'Nota global', created_at: 101, updated_at: 101 }
		]);
		const allNotes = await desktop.listNotes();
		expect(invoke).toHaveBeenCalledWith('desktop_list_notes', {});
		expect(allNotes).toHaveLength(1);
		expect(allNotes[0].relativePath).toBe('curso/aula.mp4');

		// createNote
		vi.mocked(invoke).mockResolvedValueOnce({
			note_id: 'n3', media_id: 'm1', position_seconds: 60, content: 'Nova nota', created_at: 102, updated_at: 102
		});
		const created = await desktop.createNote('m1', 60, 'Nova nota');
		expect(invoke).toHaveBeenCalledWith('desktop_create_note', { mediaId: 'm1', positionSeconds: 60, content: 'Nova nota' });
		expect(created.noteId).toBe('n3');

		// updateNote
		vi.mocked(invoke).mockResolvedValueOnce({
			note_id: 'n3', media_id: 'm1', position_seconds: 60, content: 'Nota alterada', created_at: 102, updated_at: 103
		});
		const updated = await desktop.updateNote('n3', 'Nota alterada');
		expect(invoke).toHaveBeenCalledWith('desktop_update_note', { noteId: 'n3', content: 'Nota alterada' });
		expect(updated.content).toBe('Nota alterada');

		// deleteNote
		vi.mocked(invoke).mockResolvedValueOnce(undefined);
		await expect(desktop.deleteNote('n3')).resolves.toBeUndefined();
		expect(invoke).toHaveBeenCalledWith('desktop_delete_note', { noteId: 'n3' });

		// Erros mapeados
		vi.mocked(invoke).mockRejectedValueOnce({ code: 'note_not_found', message: 'nota /segredo' });
		await expect(desktop.deleteNote('n_inexistente')).rejects.toThrow('Anotação não encontrada.');

		vi.mocked(invoke).mockRejectedValueOnce({ code: 'invalid_note', message: 'invalida' });
		await expect(desktop.createNote('m1', 10, ' ')).rejects.toThrow('Conteúdo da anotação inválido.');
	});

	it('manages flashcards and focus sessions list over desktop IPC with sanitized error handling', async () => {
		const desktop = new DesktopTransport();

		vi.mocked(invoke).mockResolvedValueOnce([
			{ card_id: 'c1', media_id: 'm1', front: 'Pergunta', back: 'Resposta', interval_days: 0, next_due: 100, created_at: 100, updated_at: 100 }
		]);
		const cards = await desktop.listFlashcards('m1');
		expect(invoke).toHaveBeenCalledWith('desktop_list_flashcards', { mediaId: 'm1' });
		expect(cards).toHaveLength(1);
		expect(cards[0].cardId).toBe('c1');

		vi.mocked(invoke).mockResolvedValueOnce({
			card_id: 'c2', media_id: 'm1', front: 'Frente', back: 'Verso', interval_days: 0, next_due: 101, created_at: 101, updated_at: 101
		});
		const created = await desktop.createFlashcard('m1', 'Frente', 'Verso');
		expect(invoke).toHaveBeenCalledWith('desktop_create_flashcard', { mediaId: 'm1', front: 'Frente', back: 'Verso', positionSeconds: null });
		expect(created.cardId).toBe('c2');

		vi.mocked(invoke).mockResolvedValueOnce({
			card_id: 'c2', media_id: 'm1', front: 'Frente 2', back: 'Verso 2', interval_days: 0, next_due: 101, created_at: 101, updated_at: 102
		});
		const updated = await desktop.updateFlashcard('c2', 'Frente 2', 'Verso 2');
		expect(invoke).toHaveBeenCalledWith('desktop_update_flashcard', { cardId: 'c2', front: 'Frente 2', back: 'Verso 2' });
		expect(updated.front).toBe('Frente 2');

		vi.mocked(invoke).mockResolvedValueOnce({
			card_id: 'c2', media_id: 'm1', front: 'Frente 2', back: 'Verso 2', interval_days: 1, next_due: 86502, created_at: 101, updated_at: 103
		});
		const reviewed = await desktop.reviewFlashcard('c2', 'good');
		expect(invoke).toHaveBeenCalledWith('desktop_review_flashcard', { cardId: 'c2', rating: 'good' });
		expect(reviewed.intervalDays).toBe(1);

		vi.mocked(invoke).mockResolvedValueOnce(undefined);
		await expect(desktop.deleteFlashcard('c2')).resolves.toBeUndefined();
		expect(invoke).toHaveBeenCalledWith('desktop_delete_flashcard', { cardId: 'c2' });

		vi.mocked(invoke).mockRejectedValueOnce({ code: 'flashcard_not_found', message: 'cartao /segredo' });
		await expect(desktop.deleteFlashcard('c_inexistente')).rejects.toThrow('Cartão não encontrado.');

		vi.mocked(invoke).mockRejectedValueOnce({ code: 'invalid_flashcard', message: 'invalido' });
		await expect(desktop.createFlashcard('m1', '', 'Verso')).rejects.toThrow('Conteúdo do cartão inválido.');

		vi.mocked(invoke).mockRejectedValueOnce({ code: 'invalid_review_rating', message: 'invalido' });
		await expect(desktop.reviewFlashcard('c2', 'good')).rejects.toThrow('Avaliação inválida.');

		vi.mocked(invoke).mockResolvedValueOnce([
			{ id: 'f1', kind: 'focus', planned_seconds: 1500, actual_seconds: 1500, completed: true, started_at: 100, ended_at: 1600 }
		]);
		const sessions = await desktop.listFocusSessions(25);
		expect(invoke).toHaveBeenCalledWith('desktop_list_focus_sessions', { limit: 25 });
		expect(sessions).toHaveLength(1);
		expect(sessions[0].id).toBe('f1');
	});

	it('triggers an explicit desktop rescan through the command without touching fetch', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		vi.mocked(invoke).mockResolvedValue({ complete: true, inserted: 1 });

		await expect(new DesktopTransport().rescan()).resolves.toBeUndefined();

		expect(invoke).toHaveBeenCalledWith('desktop_rescan');
		expect(fetchMock).not.toHaveBeenCalled();
		vi.unstubAllGlobals();
	});

	it('maps each stable desktop rescan error code to a sanitized message', async () => {
		vi.mocked(invoke).mockRejectedValue({ code: 'rescan_in_progress', message: '/mnt/cursos em uso' });
		await expect(new DesktopTransport().rescan()).rejects.toThrow('Já existe uma indexação em andamento.');
		vi.mocked(invoke).mockRejectedValue({ code: 'no_courses_registered', message: '/mnt/cursos sem cursos' });
		await expect(new DesktopTransport().rescan()).rejects.toThrow('Nenhum curso foi importado ainda.');
		vi.mocked(invoke).mockRejectedValue({ code: 'rescan_unavailable', message: 'falha em C:\\segredo\\cursos' });
		await expect(new DesktopTransport().rescan()).rejects.toThrow('Não foi possível indexar os cursos.');
	});

	it('falls back to a stable message for an unknown desktop rescan error code', async () => {
		vi.mocked(invoke).mockRejectedValue({ code: 'algo_desconhecido', message: 'CAMINHO privado /mnt/cursos' });
		await expect(new DesktopTransport().rescan()).rejects.toThrow('Não foi possível indexar os cursos.');
		vi.mocked(invoke).mockRejectedValue({ message: 'sem código /etc/shadow' });
		await expect(new DesktopTransport().rescan()).rejects.toThrow('Não foi possível indexar os cursos.');
	});

	it('imports a course through the native picker command without sending a path', async () => {
		vi.mocked(invoke).mockResolvedValue({ configured: true });
		await expect(new DesktopTransport().importCourse()).resolves.toBeUndefined();
		// The webview only triggers the native picker; no path crosses the IPC.
		expect(invoke).toHaveBeenCalledWith('desktop_import_course');
	});

	it('never offers server path import on the desktop', async () => {
		await expect(new DesktopTransport().importCoursePath('C:\\cursos')).rejects.toThrow('seletor nativo');
	});

	it('maps course import errors to sanitized messages without the path', async () => {
		vi.mocked(invoke).mockRejectedValue({ code: 'course_path_invalid', message: '/mnt/cursos não é válido' });
		await expect(new DesktopTransport().importCourse()).rejects.toThrow('A pasta escolhida não é um curso válido.');
		vi.mocked(invoke).mockRejectedValue({ code: 'courses_config_unavailable', message: 'falha em C:\\segredo' });
		await expect(new DesktopTransport().importCourse()).rejects.toThrow('Não foi possível salvar a configuração do aplicativo.');
	});

	it('removes a course through the IPC command sending only the opaque identity', async () => {
		vi.mocked(invoke).mockResolvedValue({ configured: true });
		await expect(new DesktopTransport().removeCourse('course-1')).resolves.toBeUndefined();
		expect(invoke).toHaveBeenCalledWith('desktop_remove_course', { courseId: 'course-1' });

		vi.mocked(invoke).mockRejectedValue({ code: 'courses_config_unavailable', message: 'falha em C:\\segredo' });
		await expect(new DesktopTransport().removeCourse('course-1')).rejects.toThrow('Não foi possível salvar a configuração do aplicativo.');
	});

	it('builds the cover URL from the opaque course identity per platform', () => {
		const linux = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)';
		const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
		expect(desktopCoverUrl('course-1', linux)).toBe('learnvault-cover://localhost/course-1');
		expect(desktopCoverUrl('course-1', windows)).toBe('http://learnvault-cover.localhost/course-1');
		expect(desktopCoverUrl('course um', linux)).toBe('learnvault-cover://localhost/course%20um');
	});

	it('addresses the desktop cover by identity and version, never by path', () => {
		const transport = new DesktopTransport();
		vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)' });
		try {
			const url = transport.coverUrl('course-1', 42)!;
			expect(url).toBe('learnvault-cover://localhost/course-1?v=42');
			expect(url).not.toContain('Acervo privado');
			expect(transport.coverUrl('course-1')).toBeNull();
			expect(transport.coverUrl('course-1', null)).toBeNull();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('imports and removes the cover through the native picker commands without sending a file', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);

		vi.mocked(invoke).mockResolvedValue({ cover_version: 1_760_000_000 });
		// The chosen file stays in Rust: nothing is sent over the IPC.
		await expect(new DesktopTransport().importCourseCover('course-1', new File([new Uint8Array([0x89])], 'capa.png'))).resolves.toBeUndefined();
		expect(invoke).toHaveBeenCalledWith('desktop_import_course_cover', { courseId: 'course-1' });
		expect(fetchMock).not.toHaveBeenCalled();

		vi.mocked(invoke).mockResolvedValue({ removed: true });
		await expect(new DesktopTransport().removeCourseCover('course-1')).resolves.toBe(true);
		expect(invoke).toHaveBeenLastCalledWith('desktop_remove_course_cover', { courseId: 'course-1' });

		vi.mocked(invoke).mockResolvedValue({ removed: false });
		await expect(new DesktopTransport().removeCourseCover('course-1')).resolves.toBe(false);
		vi.mocked(invoke).mockResolvedValue(null);
		await expect(new DesktopTransport().removeCourseCover('course-1')).resolves.toBe(false);
		vi.unstubAllGlobals();
	});

	it('maps the cover IPC errors to sanitized messages without the path', async () => {
		vi.mocked(invoke).mockRejectedValue({ code: 'course_not_found', message: 'curso em /mnt/cursos não está registrado' });
		await expect(new DesktopTransport().importCourseCover('course-1')).rejects.toThrow('Curso não encontrado.');
		vi.mocked(invoke).mockRejectedValue({ code: 'invalid_cover', message: 'arquivo /mnt/segredo/capa.bmp' });
		await expect(new DesktopTransport().importCourseCover('course-1')).rejects.toThrow('A capa precisa ser PNG, JPEG ou WebP de até 4 MiB.');
		vi.mocked(invoke).mockRejectedValue({ code: 'cover_unavailable', message: 'falha ao gravar em C:\\segredo' });
		await expect(new DesktopTransport().removeCourseCover('course-1')).rejects.toThrow('Não foi possível atualizar a capa do curso.');
		vi.mocked(invoke).mockRejectedValue({ code: 'algo_desconhecido', message: 'CAMINHO privado /mnt/cursos' });
		await expect(new DesktopTransport().removeCourseCover('course-1')).rejects.toThrow('Não foi possível remover a capa do curso.');
		vi.mocked(invoke).mockRejectedValue({ message: 'sem código /etc/shadow' });
		await expect(new DesktopTransport().importCourseCover('course-1')).rejects.toThrow('Não foi possível salvar a capa do curso.');
	});
	it('checks updates via desktop IPC without touching fetch', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		vi.mocked(invoke).mockResolvedValueOnce({
			available: true,
			currentVersion: '0.8.0',
			version: '0.9.0',
			body: 'Novos recursos botânicos',
			date: '2026-11-01'
		});
		const desktop: Transport = new DesktopTransport();
		const status = await desktop.checkUpdate(true);
		expect(status).toMatchObject({
			enabled: true,
			available: true,
			current: '0.8.0',
			latest: '0.9.0',
			changelog: 'Novos recursos botânicos'
		});
		expect(fetchMock).not.toHaveBeenCalled();
		expect(invoke).toHaveBeenCalledWith('desktop_check_update');

		vi.mocked(invoke).mockResolvedValueOnce(true);
		await expect(desktop.downloadUpdate?.()).resolves.toBe(true);
		expect(invoke).toHaveBeenCalledWith('desktop_download_update');

		// Restarting installs the retained bytes; Tauri restarts the process on success.
		vi.mocked(invoke).mockResolvedValueOnce(true);
		await expect(desktop.restartToUpdate?.()).resolves.toBe(true);
		expect(invoke).toHaveBeenCalledWith('desktop_restart_to_update');

		// No update available (up-to-date): available is false and error is null
		vi.mocked(invoke).mockResolvedValueOnce({
			available: false,
			currentVersion: '0.8.0',
			version: null,
			body: null,
			date: null
		});
		const upToDate = await desktop.checkUpdate(true);
		expect(upToDate).toMatchObject({
			enabled: true,
			available: false,
			current: '0.8.0',
			latest: null,
			error: null
		});

		// Network failure or unreachable endpoint (offline): available is false and error contains the message
		vi.mocked(invoke).mockRejectedValueOnce({
			code: 'update_check_failed',
			message: 'ignorado_pelo_sanitizador'
		});
		const offlineStatus = await desktop.checkUpdate(true);
		expect(offlineStatus).toMatchObject({
			enabled: true,
			available: false,
			error: 'Não foi possível conectar ao servidor de atualizações.'
		});

		vi.unstubAllGlobals();
	});
	it('fetches update history over HTTP', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(
				JSON.stringify({
					items: [
						{ timestamp: '2026-10-31T20:00:00Z', status: 'success', from: '0.7.0', to: '0.8.0', message: 'ok' }
					]
				}),
				{ status: 200 }
			)
		);
		vi.stubGlobal('fetch', fetchMock);
		const http: Transport = new HttpTransport();
		const history = await http.updateHistory();
		expect(fetchMock).toHaveBeenCalledWith('/api/update/history');
		expect(history).toEqual([
			{ timestamp: '2026-10-31T20:00:00Z', status: 'success', from: '0.7.0', to: '0.8.0', message: 'ok' }
		]);
		vi.unstubAllGlobals();
	});

	it('normalizes flashcards and handles CRUD and review over HTTP', async () => {
		const mockCard = {
			card_id: 'card-1',
			media_id: 'media-1',
			position_seconds: 125,
			front: 'Frente',
			back: 'Verso',
			interval_days: 1,
			next_due: 1760000000,
			created_at: 1750000000,
			updated_at: 1750000000
		};
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response(JSON.stringify({ items: [mockCard] }), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify(mockCard), { status: 201 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ ...mockCard, front: 'Frente 2' }), { status: 200 }))
			.mockResolvedValueOnce(new Response(null, { status: 204 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ ...mockCard, interval_days: 2 }), { status: 200 }));

		vi.stubGlobal('fetch', fetchMock);
		const http: Transport = new HttpTransport();

		const list = await http.listFlashcards('media-1');
		expect(list).toEqual([{
			cardId: 'card-1',
			mediaId: 'media-1',
			positionSeconds: 125,
			front: 'Frente',
			back: 'Verso',
			intervalDays: 1,
			nextDue: 1760000000,
			createdAt: 1750000000,
			updatedAt: 1750000000
		}]);

		const created = await http.createFlashcard('media-1', 'Frente', 'Verso');
		expect(created.cardId).toBe('card-1');

		const updated = await http.updateFlashcard('card-1', 'Frente 2', 'Verso');
		expect(updated.front).toBe('Frente 2');

		await expect(http.deleteFlashcard('card-1')).resolves.toBeUndefined();

		const reviewed = await http.reviewFlashcard('card-1', 'good');
		expect(reviewed.intervalDays).toBe(2);

		vi.unstubAllGlobals();
	});

	it('executes favorites CRUD over HttpTransport and DesktopTransport', async () => {
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(new Response(JSON.stringify({ course_ids: ['c-1'], media_ids: ['m-1'] }), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ favorite: true }), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ favorite: false }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		const http = new HttpTransport();

		const favs = await http.listFavorites();
		expect(favs).toEqual({ courseIds: ['c-1'], mediaIds: ['m-1'] });
		expect(await http.setCourseFavorite('c-1', true)).toBe(true);
		expect(fetchMock).toHaveBeenCalledWith('/api/study/favorites/course', expect.objectContaining({
			method: 'POST',
			body: JSON.stringify({ course_id: 'c-1', favorite: true })
		}));
		expect(await http.setLessonFavorite('m-1', false)).toBe(false);
		expect(fetchMock).toHaveBeenLastCalledWith('/api/study/favorites/lesson', expect.objectContaining({
			method: 'POST',
			body: JSON.stringify({ media_id: 'm-1', favorite: false })
		}));
		vi.unstubAllGlobals();

		const invokeMock = vi.mocked(invoke);
		invokeMock.mockReset();
		invokeMock
			.mockResolvedValueOnce({ courseIds: ['c-2'], mediaIds: ['m-2'] })
			.mockResolvedValueOnce(true)
			.mockResolvedValueOnce(false);
		const desktop = new DesktopTransport();
		expect(await desktop.listFavorites()).toEqual({ courseIds: ['c-2'], mediaIds: ['m-2'] });
		expect(invokeMock).toHaveBeenCalledWith('desktop_list_favorites');
		expect(await desktop.setCourseFavorite('c-2', true)).toBe(true);
		expect(invokeMock).toHaveBeenCalledWith('desktop_set_course_favorite', { courseId: 'c-2', favorite: true });
		expect(await desktop.setLessonFavorite('m-2', false)).toBe(false);
		expect(invokeMock).toHaveBeenCalledWith('desktop_set_lesson_favorite', { mediaId: 'm-2', favorite: false });
	});

	it('manages local users and course access over HttpTransport', async () => {
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(new Response(JSON.stringify({
				items: [
					{ user_id: 'admin-1', username: 'admin', is_admin: true, created_at: 100, allowed_course_ids: null },
					{ user_id: 'usr-1', username: 'ana', is_admin: false, created_at: 200, allowed_course_ids: ['c-1'] }
				]
			}), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({
				user_id: 'usr-2', username: 'bruno', is_admin: false, created_at: 300, allowed_course_ids: ['c-1', 'c-2']
			}), { status: 201 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({
				user_id: 'usr-2', allowed_course_ids: null
			}), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ deleted: true }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		const http = new HttpTransport();

		const users = await http.listUsers();
		expect(users).toHaveLength(2);
		expect(users[1]).toEqual({
			userId: 'usr-1',
			username: 'ana',
			isAdmin: false,
			createdAt: 200,
			canTranscribe: false,
			canUseAi: false,
			allowedCourseIds: ['c-1']
		});

		const created = await http.createUser('bruno', 'senha-segura-123', ['c-1', 'c-2']);
		expect(created.username).toBe('bruno');
		expect(created.allowedCourseIds).toEqual(['c-1', 'c-2']);

		const updated = await http.setUserCourseAccess('usr-2', null);
		expect(updated).toBeNull();

		expect(await http.deleteUser('usr-2')).toBe(true);
		vi.unstubAllGlobals();
	});

	it('lists, adds, tests and removes remote sources', async () => {
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(new Response(JSON.stringify({
				sources: [
					{ id: 'src-1', name: 'Cursos', url: 'https://dav.example.test/cursos/', username: 'ana', has_password: true, credential_error: false },
					{ id: 'src-2', name: 'Sem senha', url: 'dav://dav.example.test/', username: null, has_password: false, credential_error: true }
				]
			}), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({
				id: 'src-3', name: 'Novo', url: 'davs://dav.example.test/novo/', username: 'bia', has_password: true, credential_error: false
			}), { status: 201 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, entries: 3 }), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ removed: true }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		const http = new HttpTransport();

		const sources = await http.listSources();
		expect(sources[0]).toEqual({ id: 'src-1', name: 'Cursos', url: 'https://dav.example.test/cursos/', username: 'ana', hasPassword: true, credentialError: false });
		expect(sources[1].hasPassword).toBe(false);
		expect(sources[1].credentialError).toBe(true);

		const created = await http.createSource({ name: 'Novo', url: 'davs://dav.example.test/novo/', username: 'bia', password: 'segredo' });
		expect(created.id).toBe('src-3');
		expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/sources', expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'Novo', url: 'davs://dav.example.test/novo/', username: 'bia', password: 'segredo' }) }));

		expect(await http.testSource('src-1')).toEqual({ ok: true, entries: 3, error: null });
		expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/sources/src-1/test', { method: 'POST' });

		expect(await http.deleteSource('src-1')).toBe(true);
		expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/sources/src-1', { method: 'DELETE' });
		vi.unstubAllGlobals();
	});

	it('says a scan is running when a source cannot be read or removed because of it', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 409 })));
		const http = new HttpTransport();
		await expect(http.scanSource('src-1')).rejects.toThrow(/library scan is running|varredura da biblioteca/i);
		await expect(http.deleteSource('src-1')).rejects.toThrow(/library scan is running|varredura da biblioteca/i);
		vi.unstubAllGlobals();
	});

	it('maps the stable source errors to actionable messages', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'unsupported_source_scheme' }), { status: 400 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(new HttpTransport().createSource({ name: 'SMB', url: 'smb://server/share' })).rejects.toThrow(/dav:\/\//);

		fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'username_required' }), { status: 400 }));
		await expect(new HttpTransport().createSource({ name: 'Sem usuário', url: 'https://dav.example.test/', password: 'x' })).rejects.toThrow(/username is required|usuário é obrigatório/i);

		fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: false, error: 'denied' }), { status: 200 }));
		await expect(new HttpTransport().testSource('src-1')).resolves.toEqual({ ok: false, entries: null, error: 'denied' });
		vi.unstubAllGlobals();
	});

	it('searches through the desktop IPC command with the HTTP-shaped payload', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		vi.mocked(invoke).mockResolvedValue({
			notes: [{ note_id: 'n1', media_id: 'm1', course_id: 'c1', course_title: 'Curso', lesson_path: 'Aula/01.mp4', lesson_title: 'Aula', position_seconds: 42, updated_at: 7, snippet: '<mark>termo</mark>' }],
			courses: [{ course_id: 'c1', title: 'Curso' }],
			lessons: [{ course_id: 'c1', course_title: 'Curso', media_id: 'm1', path: 'Aula/01.mp4', title: 'Aula' }],
			subtitles: [{ cue_id: 9, media_id: 'm1', course_id: 'c1', course_title: 'Curso', lesson_path: 'Aula/01.mp4', lesson_title: 'Aula', start_ms: 4500, end_ms: 8000, snippet: 'o <mark>termo</mark> exato' }]
		});

		const results = await new DesktopTransport().search('termo');

		expect(invoke).toHaveBeenCalledWith('desktop_search', { query: 'termo' });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(results.notes[0]).toMatchObject({ noteId: 'n1', positionSeconds: 42, snippet: '<mark>termo</mark>' });
		expect(results.lessons[0].path).toBe('Aula/01.mp4');
		expect(results.subtitles).toEqual([{ cueId: 9, mediaId: 'm1', courseId: 'c1', courseTitle: 'Curso', lessonPath: 'Aula/01.mp4', lessonTitle: 'Aula', startMs: 4500, endMs: 8000, snippet: 'o <mark>termo</mark> exato' }]);
		vi.unstubAllGlobals();
	});

	it('localizes transport error messages to English when locale is en', async () => {
		setLocale('en');
		const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'course_already_registered' }), { status: 400 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(new HttpTransport().importCoursePath('C:\\courses')).rejects.toThrow('This course is already imported.');

		vi.mocked(invoke).mockRejectedValueOnce({ code: 'catalog_unavailable', message: 'internal' });
		await expect(new DesktopTransport().catalog()).rejects.toThrow('Catalog unavailable.');

		vi.unstubAllGlobals();
	});
});

describe('pdf annotations', () => {
	const wire = { annotation_id: 'a1', media_id: 'p1', page: 12, kind: 'highlight', color: 'yellow', rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.03 }], quote: 'A reference cannot outlive its owner.', content: '', created_at: 100, updated_at: 100 };
	const input: NewPdfAnnotation = { page: 12, kind: 'highlight', color: 'yellow', rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.03 }], quote: 'A reference cannot outlive its owner.' };

	it('talks to the server endpoints and reads the camel-case shape', async () => {
		setLocale('en');
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const http = new HttpTransport();

		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ items: [wire] }), { status: 200 }));
		const listed = await http.listPdfAnnotations('p1');
		expect(fetchMock).toHaveBeenCalledWith('/api/study/pdf-annotations?media_id=p1');
		expect(listed[0]).toMatchObject({ annotationId: 'a1', mediaId: 'p1', page: 12, kind: 'highlight', color: 'yellow', quote: 'A reference cannot outlive its owner.' });
		expect(listed[0].rects[0].width).toBe(0.5);

		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(wire), { status: 201 }));
		await http.createPdfAnnotation('p1', input);
		const [url, options] = fetchMock.mock.calls.at(-1)!;
		expect(url).toBe('/api/study/pdf-annotations');
		expect(JSON.parse(options.body)).toEqual({ media_id: 'p1', ...input, content: '' });

		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ...wire, color: 'green' }), { status: 200 }));
		expect((await http.updatePdfAnnotation('a1', { color: 'green' })).color).toBe('green');
		expect(fetchMock).toHaveBeenLastCalledWith('/api/study/pdf-annotations/a1', expect.objectContaining({ method: 'PUT', body: '{"color":"green"}' }));

		fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
		await expect(http.deletePdfAnnotation('a1')).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenLastCalledWith('/api/study/pdf-annotations/a1', { method: 'DELETE' });

		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'invalid_pdf_annotation' }), { status: 422 }));
		await expect(http.createPdfAnnotation('p1', input)).rejects.toThrow('Invalid annotation.');
		vi.unstubAllGlobals();
	});

	it('refuses a payload with an unknown kind or color', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [{ ...wire, kind: 'strike' }] }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(new HttpTransport().listPdfAnnotations('p1')).rejects.toThrow();
		vi.unstubAllGlobals();
	});

	it('uses the desktop commands with the argument names the Rust side expects', async () => {
		const desktop = new DesktopTransport();
		vi.mocked(invoke).mockResolvedValueOnce([wire]);
		expect((await desktop.listPdfAnnotations('p1'))[0].annotationId).toBe('a1');
		expect(invoke).toHaveBeenCalledWith('desktop_list_pdf_annotations', { mediaId: 'p1' });

		vi.mocked(invoke).mockResolvedValueOnce(wire);
		await desktop.createPdfAnnotation('p1', input);
		expect(invoke).toHaveBeenCalledWith('desktop_create_pdf_annotation', { mediaId: 'p1', input: { ...input, content: '' } });

		vi.mocked(invoke).mockResolvedValueOnce({ ...wire, content: 'key idea' });
		await desktop.updatePdfAnnotation('a1', { content: 'key idea' });
		expect(invoke).toHaveBeenCalledWith('desktop_update_pdf_annotation', { annotationId: 'a1', color: null, content: 'key idea' });

		vi.mocked(invoke).mockResolvedValueOnce(null);
		await desktop.deletePdfAnnotation('a1');
		expect(invoke).toHaveBeenCalledWith('desktop_delete_pdf_annotation', { annotationId: 'a1' });

		vi.mocked(invoke).mockRejectedValueOnce({ code: 'pdf_annotation_not_found', message: 'x' });
		await expect(desktop.deletePdfAnnotation('gone')).rejects.toThrow('Anotação não encontrada.');
	});

	it('deduplicates concurrent /api/me requests and forwards keepalive on delete', async () => {
		let resolveMe!: (response: Response) => void;
		const fetchMock = vi.fn<typeof fetch>()
			.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveMe = resolve; }))
			.mockResolvedValueOnce(new Response(null, { status: 204 }));
		vi.stubGlobal('fetch', fetchMock);
		try {
			const http = new HttpTransport();
			const first = http.me();
			const second = http.me();
			expect(fetchMock).toHaveBeenCalledTimes(1);
			resolveMe(new Response(null, { status: 401 }));
			await expect(Promise.all([first, second])).resolves.toEqual([null, null]);

			await http.deleteFlashcard('c1', { keepalive: true });
			expect(fetchMock).toHaveBeenLastCalledWith('/api/study/flashcards/c1', { method: 'DELETE', keepalive: true });

			// Passes a timeout signal on /api/me so a hung check cannot block later retries (N16).
			fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
			await http.me();
			const meCall = fetchMock.mock.calls.at(-1)!;
			expect(meCall[0]).toBe('/api/me');
			expect((meCall[1] as RequestInit | undefined)?.signal).toBeDefined();

			// Daily focus goal PUT uses keepalive so closing the tab does not cancel it (D3).
			fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ daily_focus_minutes: 60 }), { status: 200 }));
			await expect(http.setDailyFocusGoal(60)).resolves.toBe(60);
			const goalCall = fetchMock.mock.calls.at(-1)!;
			expect(goalCall[0]).toBe('/api/rewards/daily-focus-goal');
			expect((goalCall[1] as RequestInit | undefined)?.keepalive).toBe(true);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe('desktop sync over IPC', () => {
	const state = { device_id: 'device-1', pull_cursor: 12, server_url: 'https://lv.example', signed_in: false, pending: 3, last_error: null, last_result: null };

	it('drives state, configure, login and logout through the named commands', async () => {
		const desktop = new DesktopTransport();

		vi.mocked(invoke).mockResolvedValueOnce(state);
		await expect(desktop.syncState()).resolves.toEqual({ deviceId: 'device-1', pullCursor: 12, serverUrl: 'https://lv.example', signedIn: false, pending: 3, refusedUnmatched: 0, refusedForbidden: 0, refusedRejected: 0, refusedToken: '', lastError: null, lastResult: null });
		expect(invoke).toHaveBeenLastCalledWith('desktop_sync_state');

		vi.mocked(invoke).mockResolvedValueOnce(state);
		await desktop.syncConfigure('https://lv.example');
		expect(invoke).toHaveBeenLastCalledWith('desktop_sync_configure', { serverUrl: 'https://lv.example' });

		vi.mocked(invoke).mockResolvedValueOnce({ ...state, signed_in: true });
		await expect(desktop.syncSignIn('ana', 'segredo')).resolves.toMatchObject({ signedIn: true });
		expect(invoke).toHaveBeenLastCalledWith('desktop_sync_login', { username: 'ana', password: 'segredo' });

		vi.mocked(invoke).mockResolvedValueOnce(state);
		await desktop.syncSignOut();
		expect(invoke).toHaveBeenLastCalledWith('desktop_sync_logout');

		vi.mocked(invoke).mockResolvedValueOnce({ ...state, refused_unmatched: 3, refused_forbidden: 2, refused_rejected: 1, refused_token: '42' });
		await expect(desktop.syncDiscardRefused('41')).resolves.toMatchObject({ refusedUnmatched: 3, refusedForbidden: 2, refusedRejected: 1, refusedToken: '42' });
		expect(invoke).toHaveBeenLastCalledWith('desktop_sync_discard_refused', { token: '41' });
	});

	it('normalizes the run summary and keeps a stable error code', async () => {
		vi.mocked(invoke).mockResolvedValueOnce({ pushed: 4, pulled: 2, pending: 1, error: 'sync_rejected' });

		await expect(new DesktopTransport().syncNow()).resolves.toEqual({ pushed: 4, pulled: 2, pending: 1, error: 'sync_rejected' });
		expect(invoke).toHaveBeenLastCalledWith('desktop_sync_now');
	});

	it('rejects a malformed state or summary instead of guessing', async () => {
		vi.mocked(invoke).mockResolvedValueOnce({ server_url: 'https://lv.example' });
		await expect(new DesktopTransport().syncState()).rejects.toThrow('Não foi possível ler o estado da sincronização.');
		vi.mocked(invoke).mockResolvedValueOnce('nada');
		await expect(new DesktopTransport().syncNow()).rejects.toThrow('Não foi possível sincronizar.');
	});

	it('maps the stable sync error codes and never forwards the raw message', async () => {
		const desktop = new DesktopTransport();

		vi.mocked(invoke).mockRejectedValueOnce({ code: 'invalid_sync_server', message: '/mnt/segredo' });
		await expect(desktop.syncConfigure('ftp://x')).rejects.toThrow('Informe só o endereço do servidor');
		vi.mocked(invoke).mockRejectedValueOnce({ code: 'sync_login_failed', message: 'senha em /mnt/segredo' });
		await expect(desktop.syncSignIn('ana', 'x')).rejects.toThrow('Usuário ou senha incorretos.');
		vi.mocked(invoke).mockRejectedValueOnce({ code: 'sync_unavailable', message: 'C:\\segredo' });
		await expect(desktop.syncNow()).rejects.toThrow('Não foi possível alcançar o servidor de sincronização.');
		vi.mocked(invoke).mockRejectedValueOnce({ code: 'algo_desconhecido', message: 'C:\\segredo' });
		await expect(desktop.syncState()).rejects.toThrow('Não foi possível ler o estado da sincronização.');
	});

	it('accepts only the server address the Rust rule accepts', () => {
		for (const url of ['http://host', 'https://lv.example', 'http://127.0.0.1:8090', 'https://lv.example/']) expect(validSyncServerUrl(url)).toBe(true);
		for (const url of ['', 'lv.example', 'ftp://host', 'https://user@host', 'https://host/path', 'https://host?x=1', 'https://host#top', 'https://host?', 'http://']) expect(validSyncServerUrl(url)).toBe(false);
	});

	it('never sends session or username outside the login call', async () => {
		vi.mocked(invoke).mockResolvedValue({ ...state, signed_in: true, last_result: { pushed: 1, pulled: 1, pending: 0, error: null } });

		await expect(new DesktopTransport().syncState()).resolves.toEqual(expect.objectContaining({ signedIn: true, lastResult: { pushed: 1, pulled: 1, pending: 0, error: null } }));
		expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain('session');
	});
});

describe('payload errors', () => {
	const messageOf = (run: () => unknown): string => {
		try {
			run();
		} catch (cause) {
			return (cause as Error).message;
		}
		throw new Error('expected a payload rejection');
	};

	it('reports a payload error in English with no Portuguese text', () => {
		setLocale('en');
		const malformed = [
			() => normalizeCatalog({ nodes: [] }),
			() => normalizeSyncState({}),
			() => normalizeSyncResult(null),
			() => normalizeSearchResults({ notes: 'nope' }),
			() => normalizeStudyProgress({ media_id: 'm1' })
		];
		for (const run of malformed) {
			const message = messageOf(run);
			expect(message).toMatch(/^Invalid server response: /);
			expect(message).not.toMatch(/inválid|ausente|incomplet[oa]|servidor|catálogo|campo/i);
		}
	});

	it('keeps the Portuguese prefix and detail for pt-BR', () => {
		setLocale('pt-BR');
		expect(() => normalizeSyncState(null)).toThrow('Resposta inválida do servidor: estado de sincronização ausente.');
		expect(() => normalizeSyncState({})).toThrow('Resposta inválida do servidor: estado de sincronização incompleto.');
		expect(() => normalizeSyncResult(null)).toThrow('Resposta inválida do servidor: resultado de sincronização inválido.');
	});

	it('keeps a malformed desktop weekly goal as an English payload error', async () => {
		setLocale('en');
		vi.mocked(invoke).mockResolvedValue(9);
		await expect(new DesktopTransport().setWeeklyGoal(3)).rejects.toThrow('Invalid server response: invalid weekly goal.');
	});
});

describe('sync payload normalization', () => {
	it('keeps summaries and state in the camelCase contract', () => {
		expect(normalizeSyncResult({ pushed: 2, pulled: 0, pending: 7, error: null })).toEqual({ pushed: 2, pulled: 0, pending: 7, error: null });
		expect(normalizeSyncState({ device_id: 'd', pull_cursor: 0, server_url: '', signed_in: false, pending: 0, last_error: 'session_expired', last_result: { pushed: 0, pulled: 0, pending: 0, error: 'session_expired' } })).toEqual({
			deviceId: 'd', pullCursor: 0, serverUrl: '', signedIn: false, pending: 0, refusedUnmatched: 0, refusedForbidden: 0, refusedRejected: 0, refusedToken: '', lastError: 'session_expired', lastResult: { pushed: 0, pulled: 0, pending: 0, error: 'session_expired' }
		});
	});
});

describe('remote courses in the catalog', () => {
	it('keeps the remote flag only when the server sends it', () => {
		const node = (extra: object) => ({ title: 'Redes', path: '', role: 'course', course_id: 'c', files: [], loose_files: [], children: [], ...extra });
		const [remote, local, falsy] = normalizeCatalog({ complete: true, nodes: [node({ remote: true }), node({}), node({ remote: 'yes' })] }).nodes;
		expect(remote.remote).toBe(true);
		expect('remote' in local).toBe(false);
		expect('remote' in falsy).toBe(false);
	});
});

describe('remote source folders', () => {
	it('reads a folder listing and treats an unknown state as not choosable', () => {
		const listing = normalizeSourceListing({ path: 'A', folders: [{ name: 'B', path: 'A/B', state: 'free' }, { name: 'C', path: 'A/C', state: 'surprise' }], media_files: 2, other_files: 1, truncated: true });
		expect(listing).toEqual({ path: 'A', folders: [{ name: 'B', path: 'A/B', state: 'free' }, { name: 'C', path: 'A/C', state: 'inside_root' }], mediaFiles: 2, otherFiles: 1, truncated: true });
	});

	it('rejects a listing or a folder that is not well formed', () => {
		expect(() => normalizeSourceListing(null)).toThrow();
		expect(() => normalizeSourceListing({ path: 'A' })).toThrow();
		expect(() => normalizeSourceListing({ path: 'A', folders: [{ name: 'B' }] })).toThrow();
	});

	it('reads the chosen courses, the result of a choice and the scan summary', () => {
		expect(normalizeSourceRoots({ roots: [{ id: 'r', name: 'Redes', path: 'A/Redes' }] })).toEqual([{ id: 'r', name: 'Redes', path: 'A/Redes' }]);
		expect(normalizeSourceRoots({})).toEqual([]);
		expect(() => normalizeSourceRoots({ roots: [{ id: 'r' }] })).toThrow();
		expect(normalizeSourceRootsResult({ created: [{ id: 'r', name: 'N', path: 'P' }], skipped: [{ path: 'Q', reason: 'overlaps_existing_root' }, { reason: 'x' }] })).toEqual({ created: [{ id: 'r', name: 'N', path: 'P' }], skipped: [{ path: 'Q', reason: 'overlaps_existing_root' }] });
		expect(normalizeSourceScan({ complete: true, inserted: 4 })).toEqual({ complete: true, inserted: 4 });
		expect(normalizeSourceScan({})).toEqual({ complete: false, inserted: 0 });
	});
});

describe('backup transport and error mapping', () => {
	it('maps payload_too_large, invalid_backup_database, and no_admin_user and restricts 403 credentials mapping', async () => {
		setLocale('en');
		expect(await backupErrorMessage(new Response(JSON.stringify({ error: 'payload_too_large' }), { status: 413 }))).toBe('The backup is larger than the 1 GiB limit.');
		expect(await backupErrorMessage(new Response(JSON.stringify({ error: 'invalid_backup_database' }), { status: 400 }))).toBe('The backup database is invalid or damaged.');
		expect(await backupErrorMessage(new Response(JSON.stringify({ error: 'no_admin_user' }), { status: 400 }))).toBe('This backup does not contain an administrator account.');
		expect(await backupErrorMessage(new Response(JSON.stringify({ error: 'credentials_change_required' }), { status: 403 }))).toBe(credentialsChangeMessage());
		expect(await backupErrorMessage(new Response(JSON.stringify({ error: 'csrf_failed' }), { status: 403 }))).toContain('came from another site');
		const other403 = await backupErrorMessage(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }));
		expect(other403).not.toBe(credentialsChangeMessage());
		expect(other403).toBe('The backup request failed. Your current data was not changed.');
	});

	it('defers revoking the encrypted backup blob URL by 60 seconds', async () => {
		vi.useFakeTimers();
		const revoke = vi.fn();
		const create = vi.fn(() => 'blob:backup');
		vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('LVBACKUP1\n', { status: 200, headers: { 'Content-Disposition': 'attachment; filename="test.lvbackup"' } })));
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		try {
			await new HttpTransport().downloadEncryptedBackup('my-secret-passphrase');
			expect(click).toHaveBeenCalledOnce();
			expect(revoke).not.toHaveBeenCalled();
			vi.advanceTimersByTime(59_999);
			expect(revoke).not.toHaveBeenCalled();
			vi.advanceTimersByTime(1);
			expect(revoke).toHaveBeenCalledWith('blob:backup');
		} finally {
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});
});
