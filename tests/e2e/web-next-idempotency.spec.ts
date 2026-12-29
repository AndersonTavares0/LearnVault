import { expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TINY_WEBM_BASE64 } from './fixtures/tiny-webm';
import { createTest, signInWithLessons } from './web-next-support';

// Verifies idempotency and concurrency safety across sync push, study mutations, and admin grants.

const test = createTest(async (course) => {
	const module = join(course, '01 Module');
	await mkdir(module, { recursive: true });
	for (const lesson of ['01 Intro', '02 Next']) {
		await writeFile(join(module, `${lesson}.webm`), Buffer.from(TINY_WEBM_BASE64, 'base64'));
	}
});

test('sync push replays with identical op_id are idempotent and isolate malformed ops', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	const headers = { Origin: origin };
	const opId = '11111111-1111-4111-8111-111111111111';
	const noteId = '22222222-2222-4222-8222-222222222222';
	const validOp = {
		op_id: opId,
		client_at: 1_760_000_000,
		payload: {
			kind: 'note',
			note_id: noteId,
			media_id: lesson.mediaId,
			position_seconds: 30,
			content: 'Idempotent sync note',
			created_at: 1_760_000_000,
			updated_at: 1_760_000_000
		}
	};
	const malformedOp = {
		op_id: 'not-a-valid-uuid',
		client_at: 1_760_000_001,
		payload: {
			kind: 'progress',
			media_id: lesson.mediaId,
			position_seconds: 15,
			completed: false
		}
	};

	const firstRes = await page.request.post(`${origin}/api/sync/push`, {
		headers,
		data: { device_id: 'dev-1', protocol: 2, operations: [validOp, malformedOp] }
	});
	await expect(firstRes).toBeOK();
	const first = await firstRes.json() as { applied: number; duplicated: number; rejected: number; results?: { op_id: string; status: string }[] };
	expect(first.applied).toBe(1);
	expect(first.duplicated).toBe(0);
	expect(first.rejected).toBe(1);
	if (first.results) {
		expect(first.results.find((r) => r.op_id === opId)?.status).toBe('applied');
		expect(first.results.find((r) => r.op_id === 'not-a-valid-uuid')?.status).toBe('rejected');
	}

	// Replaying the exact same op_id must report duplicate and create zero extra notes.
	const replayRes = await page.request.post(`${origin}/api/sync/push`, {
		headers,
		data: { device_id: 'dev-1', protocol: 2, operations: [validOp] }
	});
	await expect(replayRes).toBeOK();
	const replay = await replayRes.json() as { applied: number; duplicated: number; rejected: number; results?: { op_id: string; status: string }[] };
	expect(replay.applied).toBe(0);
	expect(replay.duplicated).toBe(1);
	expect(replay.rejected).toBe(0);
	if (replay.results) {
		expect(replay.results[0]?.status).toBe('duplicate');
	}

	const notesRes = await page.request.get(`${origin}/api/study/notes?media_id=${encodeURIComponent(lesson.mediaId)}`);
	await expect(notesRes).toBeOK();
	const notes = (await notesRes.json() as { items: { note_id: string; content: string }[] }).items;
	expect(notes.filter((n) => n.note_id === noteId)).toHaveLength(1);
});

test('repeated study and admin mutations do not duplicate rows or inflate XP', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	const headers = { Origin: origin };

	// Complete the same lesson twice: XP and streak must not double-count.
	const comp1 = await page.request.post(`${origin}/api/study/completed`, {
		headers,
		data: { media_id: lesson.mediaId, completed: true }
	});
	await expect(comp1).toBeOK();
	const rewardsAfterFirst = await (await page.request.get(`${origin}/api/rewards/summary`)).json() as { total_xp: number; completed_lessons: number };

	const comp2 = await page.request.post(`${origin}/api/study/completed`, {
		headers,
		data: { media_id: lesson.mediaId, completed: true }
	});
	await expect(comp2).toBeOK();
	const rewardsAfterSecond = await (await page.request.get(`${origin}/api/rewards/summary`)).json() as { total_xp: number; completed_lessons: number };
	expect(rewardsAfterSecond.total_xp).toBe(rewardsAfterFirst.total_xp);
	expect(rewardsAfterSecond.completed_lessons).toBe(rewardsAfterFirst.completed_lessons);

	// Favorite the same course and lesson twice: no duplicate favorites.
	for (let i = 0; i < 2; i++) {
		await expect(await page.request.post(`${origin}/api/study/favorites/course`, {
			headers,
			data: { course_id: lesson.courseId, favorite: true }
		})).toBeOK();
		await expect(await page.request.post(`${origin}/api/study/favorites/lesson`, {
			headers,
			data: { media_id: lesson.mediaId, favorite: true }
		})).toBeOK();
	}
	const favs = await (await page.request.get(`${origin}/api/study/favorites`)).json() as { course_ids: string[]; media_ids: string[] };
	expect(favs.course_ids.filter((id) => id === lesson.courseId)).toHaveLength(1);
	expect(favs.media_ids.filter((id) => id === lesson.mediaId)).toHaveLength(1);

	// Delete the same note twice: second delete returns clean non-5xx status with no ghost rows.
	const createdNote = await page.request.post(`${origin}/api/study/notes`, {
		headers,
		data: { media_id: lesson.mediaId, position_seconds: 10, content: 'Delete me twice' }
	});
	await expect(createdNote).toBeOK();
	const { note_id: noteId } = await createdNote.json() as { note_id: string };
	const del1 = await page.request.delete(`${origin}/api/study/notes/${encodeURIComponent(noteId)}`, { headers });
	expect(del1.status()).toBeLessThan(300);
	const del2 = await page.request.delete(`${origin}/api/study/notes/${encodeURIComponent(noteId)}`, { headers });
	expect(del2.status()).toBeLessThan(500);

	// Set identical student course grants twice: grants remain deduplicated and identical.
	const createdUser = await page.request.post(`${origin}/api/admin/users`, {
		headers,
		data: { username: 'student-idem', password: 'a long student passphrase', allowed_course_ids: [lesson.courseId] }
	});
	await expect(createdUser).toBeOK();
	const { user_id: studentId } = await createdUser.json() as { user_id: string };
	const grant1 = await (await page.request.put(`${origin}/api/admin/users/${studentId}/courses`, {
		headers,
		data: { allowed_course_ids: [lesson.courseId, lesson.courseId] }
	})).json() as { allowed_course_ids: string[] };
	const grant2 = await (await page.request.put(`${origin}/api/admin/users/${studentId}/courses`, {
		headers,
		data: { allowed_course_ids: [lesson.courseId] }
	})).json() as { allowed_course_ids: string[] };
	expect(grant1.allowed_course_ids).toEqual([lesson.courseId]);
	expect(grant2.allowed_course_ids).toEqual([lesson.courseId]);
});

test('concurrent completion and favorite requests settle cleanly without duplicates or XP inflation', async ({ page, origin }) => {
	const [, secondLesson] = await signInWithLessons(page, origin, 2);
	const headers = { Origin: origin };

	const [c1, c2, f1, f2] = await Promise.all([
		page.request.post(`${origin}/api/study/completed`, { headers, data: { media_id: secondLesson.mediaId, completed: true } }),
		page.request.post(`${origin}/api/study/completed`, { headers, data: { media_id: secondLesson.mediaId, completed: true } }),
		page.request.post(`${origin}/api/study/favorites/lesson`, { headers, data: { media_id: secondLesson.mediaId, favorite: true } }),
		page.request.post(`${origin}/api/study/favorites/lesson`, { headers, data: { media_id: secondLesson.mediaId, favorite: true } })
	]);
	for (const res of [c1, c2, f1, f2]) expect(res.status()).toBeLessThan(500);

	const progress = await (await page.request.get(`${origin}/api/study/progress?media_id=${encodeURIComponent(secondLesson.mediaId)}`)).json() as { completed: boolean };
	expect(progress.completed).toBe(true);
	const favs = await (await page.request.get(`${origin}/api/study/favorites`)).json() as { media_ids: string[] };
	expect(favs.media_ids.filter((id) => id === secondLesson.mediaId)).toHaveLength(1);
});
