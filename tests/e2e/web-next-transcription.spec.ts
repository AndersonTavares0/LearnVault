import { expect, type Page } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { TINY_VP9_WEBM_BASE64 } from './fixtures/tiny-webm';
import { collectCspViolations, createTest, expectNoAxeViolations, openLesson, signIn, signInWithLessons } from './web-next-support';

// The server runs real child processes for transcription; these scripts stand in for FFmpeg and whisper.cpp.
// `mode=wait` keeps the whisper process alive until a `go` file appears, so the test can see progress and cancel.
const FAKE_FFMPEG = `#!/bin/sh
[ "$1" = "-version" ] && exit 0
for last; do :; done
case "$last" in
  pipe:*|-*) exit 0 ;;
esac
cat > "$last"
`;

const FAKE_WHISPER = `#!/bin/sh
dir=$(dirname "$2")
while [ $# -gt 0 ]; do
  if [ "$1" = "-of" ]; then out=$2; fi
  shift
done
echo "whisper_full_with_state: auto-detected language: pt (p = 0.97)" >&2
echo "whisper_print_progress_callback: progress =  45%" >&2
if [ "$(cat "$dir/mode")" = "wait" ]; then
  while [ ! -e "$dir/go" ]; do sleep 0.05; done
  rm -f "$dir/go"
fi
printf 'WEBVTT\\n\\n00:00:00.000 --> 00:00:02.000\\n%s\\n\\n' "$(cat "$dir/cue")" > "$out.vtt"
`;

const test = createTest(async (course, root) => {
	const module = join(course, '01 Module');
	await mkdir(module, { recursive: true });
	await writeFile(join(module, '01 Lesson.webm'), Buffer.from(TINY_VP9_WEBM_BASE64, 'base64'));
	await writeFile(join(root, 'ffmpeg'), FAKE_FFMPEG, { mode: 0o755 });
	await writeFile(join(root, 'whisper-cli'), FAKE_WHISPER, { mode: 0o755 });
	await writeFile(join(root, 'model.bin'), 'model');
	await writeFile(join(root, 'mode'), 'ok');
	await writeFile(join(root, 'cue'), 'A synthetic lecture about zygomorphic ownership');
}, (root) => ({
	FFMPEG_PATH: join(root, 'ffmpeg'),
	WHISPER_CLI_PATH: join(root, 'whisper-cli'),
	WHISPER_MODEL_PATH: join(root, 'model.bin')
}));

const rootOf = (libraryDir: string) => dirname(libraryDir);

async function setMode(libraryDir: string, mode: 'ok' | 'wait') {
	const root = rootOf(libraryDir);
	await rm(join(root, 'go'), { force: true });
	await writeFile(join(root, 'mode'), mode);
}

async function release(libraryDir: string, cue: string) {
	const root = rootOf(libraryDir);
	await writeFile(join(root, 'cue'), cue);
	await writeFile(join(root, 'go'), 'go');
}

async function openTranscript(page: Page) {
	await page.getByRole('toolbar', { name: 'Player controls' }).getByRole('button', { name: 'Transcript' }).click();
	return page.getByRole('complementary', { name: 'Transcript' });
}

test('generates subtitles, shows progress, regenerates, searches and deletes them', async ({ page, origin, libraryDir }) => {
	test.setTimeout(60_000);
	const csp = collectCspViolations(page);
	const [lesson] = await signInWithLessons(page, origin, 1);
	await openLesson(page, lesson);
	const transcript = await openTranscript(page);
	// The offer answers the empty state, so it comes after it.
	await expect(transcript.getByRole('button', { name: 'Generate subtitles' })).toBeVisible();
	const emptyState = (await transcript.textContent())!;
	expect(emptyState.indexOf('no subtitle file')).toBeLessThan(emptyState.indexOf('Generate subtitles'));
	await transcript.getByRole('button', { name: 'Generate subtitles' }).click();
	await expect(transcript.getByRole('list', { name: 'Transcript' })).toContainText('zygomorphic ownership', { timeout: 15_000 });
	await expect(transcript.getByText(/Generated automatically on this server/)).toBeVisible();
	await expect(page.locator('video track')).toHaveCount(1);
	await expectNoAxeViolations(page, 'Generated subtitles');

	const openSearch = page.getByRole('button', { name: 'Open search' });
	await openSearch.click();
	const search = page.getByRole('combobox', { name: 'Search notes, courses and lessons' });
	await search.fill('zygomorphic');
	const option = page.getByRole('option', { name: /generated automatically/i });
	await expect(option).toBeVisible();
	await expect(option).toContainText('zygomorphic');
	await search.press('Escape');

	// Regenerating keeps the old track while the new job runs, then replaces its text and address.
	await setMode(libraryDir, 'wait');
	// The controls of a finished track rest folded, so the lines stay in view.
	await expect(transcript.getByRole('button', { name: 'Generate again' })).toBeHidden();
	await transcript.getByText('Manage generated subtitles').click();
	await transcript.getByRole('button', { name: 'Generate again' }).click();
	const regenerate = page.getByRole('alertdialog');
	await expect(regenerate.getByRole('heading', { name: 'Generate the subtitles again?' })).toBeVisible();
	await regenerate.getByRole('button', { name: 'Generate again' }).click();
	await expect(transcript.getByRole('progressbar', { name: 'Subtitle generation' })).toBeVisible();
	// Axe would read the colours of the dialog's fade-out.
	await expect(regenerate).toHaveCount(0);
	await expectNoAxeViolations(page, 'Subtitle generation progress');
	await expect(transcript.getByRole('list', { name: 'Transcript' })).toContainText('zygomorphic ownership');
	await page.waitForTimeout(1100);
	await release(libraryDir, 'A regenerated lecture about zymurgy');
	await expect(transcript.getByRole('list', { name: 'Transcript' })).toContainText('zymurgy', { timeout: 15_000 });

	await transcript.getByText('Manage generated subtitles').click();
	await transcript.getByRole('button', { name: 'Delete generated subtitles' }).click();
	const remove = page.getByRole('alertdialog');
	await expect(remove.getByRole('heading', { name: 'Delete the generated subtitles?' })).toBeVisible();
	await remove.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(transcript.getByRole('button', { name: 'Generate subtitles' })).toBeVisible();
	await expect(transcript.getByRole('list', { name: 'Transcript' })).toHaveCount(0);
	await expect(page.locator('video track')).toHaveCount(0);

	await openSearch.click();
	await page.getByRole('combobox', { name: 'Search notes, courses and lessons' }).fill('zymurgy');
	await expect(page.getByRole('option', { name: /generated automatically/i })).toHaveCount(0);
	expect(csp).toEqual([]);
});

test('shows a running job and cancels it, then starts again', async ({ page, origin, libraryDir }) => {
	test.setTimeout(60_000);
	const [lesson] = await signInWithLessons(page, origin, 1);
	await setMode(libraryDir, 'wait');
	await openLesson(page, lesson);
	const transcript = await openTranscript(page);
	await transcript.getByRole('button', { name: 'Generate subtitles' }).click();
	const progress = transcript.getByRole('progressbar', { name: 'Subtitle generation' });
	await expect(progress).toBeVisible();
	await expect(transcript.getByText('45%')).toBeVisible({ timeout: 10_000 });
	await transcript.getByRole('button', { name: 'Cancel generation' }).click();
	await expect(transcript.getByRole('button', { name: 'Generate subtitles' })).toBeVisible({ timeout: 10_000 });
	await expect(progress).toHaveCount(0);

	await setMode(libraryDir, 'ok');
	await transcript.getByRole('button', { name: 'Generate subtitles' }).click();
	await expect(transcript.getByRole('list', { name: 'Transcript' })).toContainText('zygomorphic ownership', { timeout: 15_000 });
});

test('a student needs the transcription permission granted in Settings', async ({ page, browser, origin }) => {
	test.setTimeout(60_000);
	const [lesson] = await signInWithLessons(page, origin, 1);
	const created = await page.request.post(`${origin}/api/admin/users`, {
		headers: { Origin: origin },
		data: { username: 'ana', password: 'a long student passphrase', allowed_course_ids: [lesson.courseId] }
	});
	await expect(created).toBeOK();
	const { user_id: studentId } = await created.json();
	const viewer = await browser.newContext();
	try {
		const student = await viewer.newPage();
		await signIn(student, origin, 'ana', 'a long student passphrase');
		await openLesson(student, lesson);
		const transcript = await openTranscript(student);
		await expect(transcript.getByText(/no subtitle file/)).toBeVisible();
		await expect(transcript.getByRole('button', { name: 'Generate subtitles' })).toHaveCount(0);

		await page.goto(`${origin}/#/settings#users`);
		await expect(page.getByRole('heading', { name: 'Accounts and course access' })).toBeVisible();
		await page.getByRole('button', { name: 'Edit ana' }).click();
		await expectNoAxeViolations(page, 'Transcription permission');
		const permission = page.getByRole('checkbox', { name: 'Generate subtitles' });
		await expect(permission).not.toBeChecked();
		await permission.check();
		const patched = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().endsWith(`/api/admin/users/${studentId}`));
		await page.getByRole('button', { name: 'Save', exact: true }).click();
		expect((await patched).ok()).toBe(true);
		const users = await (await page.request.get(`${origin}/api/admin/users`)).json();
		expect(users.items.find((user: { user_id: string }) => user.user_id === studentId).can_transcribe).toBe(true);

		await student.reload();
		const allowed = await openTranscript(student);
		await expect(allowed.getByRole('button', { name: 'Generate subtitles' })).toBeVisible();
	} finally {
		await viewer.close();
	}
});
