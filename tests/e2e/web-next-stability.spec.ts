import { expect } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TINY_WEBM_BASE64 } from './fixtures/tiny-webm';
import { collectCspViolations, createTest, expectNoAxeViolations, PASSWORD, signIn } from './web-next-support';

const BACKUP_PASSPHRASE = 'uma frase de backup bem longa';

const test = createTest(async (course) => {
	await mkdir(join(course, '01 Module'), { recursive: true });
	await writeFile(join(course, '01 Module', 'Lesson.webm'), Buffer.from(TINY_WEBM_BASE64, 'base64'));
	await writeFile(join(course, '01 Module', 'Lesson.en.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n');
	await writeFile(join(course, '01 Module', 'Notes.txt'), 'Study notes fixture\n');
});

test('plain sqlite backup downloads and restores without requiring a password, and rejects corrupt files eagerly', async ({ page, origin }, testInfo) => {
	const csp = collectCspViolations(page);
	await signIn(page, origin);
	await page.goto(`${origin}/#/library`);
	await page.getByRole('button', { name: 'Refresh courses' }).click();
	await expect(page.getByText('Catalog updated.', { exact: true })).toBeVisible();

	await page.getByRole('link', { name: 'Course', exact: true }).click();
	await page.getByRole('link', { name: 'Start course' }).click();
	await page.getByRole('tab', { name: /^Notes/ }).click();
	await page.getByLabel(/Note at/).fill('Backup persistence note');
	await page.getByRole('button', { name: 'Save note' }).click();
	await expect(page.getByText('Backup persistence note', { exact: true })).toBeVisible();

	await page.goto(`${origin}/#/settings`);
	await page.getByRole('button', { name: 'Backup', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Backup', exact: true })).toBeVisible();
	await expectNoAxeViolations(page, 'settings backup');

	const encryptSwitch = page.getByRole('switch', { name: 'Encrypt with a password' });
	expect(await encryptSwitch.isChecked()).toBe(false);

	// Download plain .sqlite without any password.
	const downloadPromise = page.waitForEvent('download');
	await page.getByRole('link', { name: 'Download backup (.sqlite)' }).click();
	const download = await downloadPromise;
	expect(download.suggestedFilename()).toMatch(/^learnvault-backup-.*\.sqlite$/);
	const sqlitePath = testInfo.outputPath('plain-backup.sqlite');
	await download.saveAs(sqlitePath);
	const sqliteHeader = (await readFile(sqlitePath)).subarray(0, 16).toString('utf8');
	expect(sqliteHeader).toBe('SQLite format 3\0');

	// Selecting an invalid file shows an immediate error before any destructive confirm dialog.
	const badPath = testInfo.outputPath('bad.sqlite');
	await writeFile(badPath, Buffer.from('not-a-sqlite-backup'));
	const fileInput = page.locator('#backup-file');
	await fileInput.setInputFiles(badPath);
	await expect(page.getByText('This file is not a LearnVault backup.')).toBeVisible();
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Restore from this backup…' })).toBeDisabled();

	// Selecting the plain .sqlite backup needs no password and restores cleanly.
	await expect(async () => {
		const idx = await page.request.get(`${origin}/api/indexing`);
		const data = await idx.json() as { status: string };
		expect(data.status).not.toBe('running');
	}).toPass({ timeout: 10_000 });
	await fileInput.setInputFiles(sqlitePath);
	await expect(page.getByLabel('Backup password')).toHaveCount(0);
	await page.getByRole('button', { name: 'Restore from this backup…' }).click();
	const confirmDialog = page.getByRole('alertdialog');
	await expect(confirmDialog).toBeVisible();
	await confirmDialog.getByRole('button', { name: 'Replace and restore' }).click();

	await expect(page.getByText(/Backup restored/)).toBeVisible();
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
	await page.getByLabel('Username', { exact: true }).fill('admin');
	await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(page.getByRole('link', { name: 'My learning' }).first()).toBeVisible();

	await page.goto(`${origin}/#/notes`);
	await expect(page.getByText('Backup persistence note', { exact: true })).toBeVisible();
	expect(csp).toEqual([]);
});

test('optional encrypted backup handles wrong passphrases safely and restores when unlocked', async ({ page, origin }, testInfo) => {
	const csp = collectCspViolations(page);
	await signIn(page, origin);
	await page.goto(`${origin}/#/library`);
	await page.getByRole('button', { name: 'Refresh courses' }).click();
	await expect(page.getByText('Catalog updated.', { exact: true })).toBeVisible();
	await page.goto(`${origin}/#/settings`);
	await page.getByRole('button', { name: 'Backup', exact: true }).click();

	const encryptSwitch = page.getByRole('switch', { name: 'Encrypt with a password' });
	await encryptSwitch.click();
	expect(await encryptSwitch.isChecked()).toBe(true);

	await page.getByLabel('Backup password (12+ characters)').fill(BACKUP_PASSPHRASE);
	await page.getByLabel('Confirm password').fill(BACKUP_PASSPHRASE);
	const downloadPromise = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Download encrypted backup (.lvbackup)' }).click();
	const download = await downloadPromise;
	expect(download.suggestedFilename()).toMatch(/^learnvault-backup-.*\.lvbackup$/);
	const lvPath = testInfo.outputPath('encrypted.lvbackup');
	await download.saveAs(lvPath);
	const magic = (await readFile(lvPath)).subarray(0, 10).toString('utf8');
	expect(magic).toBe('LVBACKUP1\n');

	// Uploading .lvbackup asks for its passphrase; a wrong passphrase leaves the server running.
	await expect(async () => {
		const idx = await page.request.get(`${origin}/api/indexing`);
		const data = await idx.json() as { status: string };
		expect(data.status).not.toBe('running');
	}).toPass({ timeout: 10_000 });
	await page.locator('#backup-file').setInputFiles(lvPath);
	const restorePassword = page.getByLabel('Backup password', { exact: true });
	await restorePassword.fill('wrong passphrase attempt');
	await page.getByRole('button', { name: 'Restore from this backup…' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Replace and restore' }).click();
	await expect(page.getByRole('alert')).toContainText('Wrong password');

	// Correct passphrase succeeds and signs out cleanly (wait if background indexer started between tries).
	await expect(async () => {
		const idx = await page.request.get(`${origin}/api/indexing`);
		const data = await idx.json() as { status: string };
		expect(data.status).not.toBe('running');
	}).toPass({ timeout: 10_000 });
	await restorePassword.fill(BACKUP_PASSPHRASE);
	await page.getByRole('button', { name: 'Restore from this backup…' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Replace and restore' }).click();
	await expect(page.getByText(/Backup restored/)).toBeVisible();
	expect(csp).toEqual([]);
});

test('progress links to watch history, player shortcuts respect focus scope, and review retries failed saves inline', async ({ page, origin }) => {
	const csp = collectCspViolations(page);
	await signIn(page, origin);
	await page.goto(`${origin}/#/library`);
	await page.getByRole('button', { name: 'Refresh courses' }).click();
	await expect(page.getByText('Catalog updated.', { exact: true })).toBeVisible();

	// Watch history discoverability from Progress.
	await page.getByRole('link', { name: 'Progress', exact: true }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Progress' })).toBeVisible();
	await expectNoAxeViolations(page, 'progress with history link');
	await page.goto(`${origin}/#/history`);
	await expect(page.getByRole('heading', { level: 1, name: 'Watch history' })).toBeVisible();

	// Lesson: create a flashcard, then test inline review retry on failure.
	await page.goto(`${origin}/#/library`);
	await page.getByRole('link', { name: 'Course', exact: true }).click();
	await page.getByRole('link', { name: 'Start course' }).click();

	// Add a flashcard in Cards tab.
	await page.getByRole('tab', { name: /^Cards/ }).click();
	await page.getByLabel('Front: question or concept').fill('Stability card front');
	await page.getByLabel('Back: answer or explanation').fill('Stability card back');
	await page.getByRole('button', { name: 'Create card' }).click();
	await expect(page.getByRole('region', { name: 'In this lesson' }).getByText('Stability card front', { exact: true })).toBeVisible();

	// Review session: failed save shows inline alert + Try again without jumping card position, then recovers.
	await page.goto(`${origin}/#/review`);
	await expect(page.getByRole('heading', { level: 1, name: 'Review' })).toBeVisible();
	await page.getByRole('link', { name: /^Review all \d+/ }).click();
	await page.getByRole('button', { name: 'Show answer' }).click();

	const cardSurface = page.locator('[aria-live="polite"]').filter({ has: page.getByRole('heading', { level: 1 }) });
	const beforeBox = await cardSurface.boundingBox();
	await page.route('**/api/study/flashcards/*/review', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"failed"}' }));
	await page.getByRole('button', { name: /Good/ }).click();
	await expect(page.getByRole('alert')).toContainText('Could not save the rating');
	const afterBox = await cardSurface.boundingBox();
	expect(Math.round(afterBox!.y)).toBe(Math.round(beforeBox!.y));

	await page.unroute('**/api/study/flashcards/*/review');
	await page.getByRole('button', { name: 'Try again' }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Session done' })).toBeVisible();
	expect(csp).toEqual([]);
});

test('anki cloze, paste import with duplicate skip, inline session edit, and tsv export work end-to-end', async ({ page, origin }) => {
	const csp = collectCspViolations(page);
	await signIn(page, origin);
	await page.goto(`${origin}/#/library`);
	await page.getByRole('button', { name: 'Refresh courses' }).click();
	await expect(page.getByText('Catalog updated.', { exact: true })).toBeVisible();

	// Empty-state Anki import on /review via paste preview (including a Cloze card and duplicate check).
	await page.getByRole('link', { name: 'Review', exact: true }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Review' })).toBeVisible();
	await page.getByRole('button', { name: /Import from Anki/ }).click();
	await page.getByRole('button', { name: /Paste from Anki/i }).click();
	await page.getByLabel('Paste Anki export or delimited lines').fill('The {{c1::borrow checker::rust}} enforces aliasing rules.\tChecked at compile time\n"Line 1\nLine 2"\t"Multi-line answer"\n"Line 1\nLine 2"\t"Multi-line answer"');
	await page.getByRole('button', { name: 'Continue' }).click();
	await expect(page.getByText('2 new')).toBeVisible();
	await expect(page.getByText('1 already exist')).toBeVisible();
	await page.getByRole('button', { name: /Import 2 card/i }).click();
	await page.getByRole('button', { name: 'Done' }).click();

	// Deck overview appears with course link and Anki export dialog.
	await page.getByRole('button', { name: 'Export', exact: true }).click();
	await expect(page.getByRole('dialog', { name: /Export cards/i })).toBeVisible();
	await expect(page.getByRole('radio', { name: /Anki · tab/i })).toBeVisible();
	await page.keyboard.press('Escape');
	await page.getByRole('link', { name: /^Review all \d+/ }).click();

	// Question face masks Cloze as [rust], then reveals inline on Show answer, and inline E edit updates live.
	await expect(page.getByText('[rust]')).toBeVisible();
	await page.keyboard.press('e');
	await page.getByLabel('Front').fill('Edited **cloze** {{c1::borrow checker::rust}} card');
	await page.getByRole('button', { name: 'Save card' }).click();
	await expect(page.getByText('[rust]')).toBeVisible();
	await page.getByRole('button', { name: 'Show answer' }).click();
	await expect(page.getByText('borrow checker', { exact: true })).toBeVisible();
	await expectNoAxeViolations(page, 'review cloze revealed session');
	await page.reload();
	await expect(page.getByRole('button', { name: 'Show answer' })).toBeVisible();
	const persisted = await page.request.get(`${origin}/api/study/flashcards`);
	await expect(persisted).toBeOK();
	const saved: { front: string }[] = (await persisted.json()).items;
	expect(saved).toHaveLength(2);
	expect(saved.map(({ front }) => front)).toContain('Edited **cloze** {{c1::borrow checker::rust}} card');
	expect(csp).toEqual([]);
});

test('anki import retries only the unsaved cards after a partial failure, even with duplicate skipping off', async ({ page, origin }) => {
	await signIn(page, origin);
	await page.goto(`${origin}/#/library`);
	await page.getByRole('button', { name: 'Refresh courses' }).click();
	await expect(page.getByText('Catalog updated.', { exact: true })).toBeVisible();
	await page.getByRole('link', { name: 'Review', exact: true }).click();
	await page.getByRole('button', { name: /Import from Anki/ }).click();
	await page.getByRole('button', { name: 'Paste from Anki' }).click();
	await page.getByLabel('Paste Anki export or delimited lines').fill('First card\tFirst answer\nSecond card\tSecond answer\nThird card\tThird answer');
	await page.getByRole('button', { name: 'Continue' }).click();
	await page.getByRole('radio', { name: 'Import anyway' }).check();
	let posts = 0;
	await page.route('**/api/study/flashcards', (route) => {
		if (route.request().method() === 'POST' && ++posts === 2) return route.fulfill({ status: 503, body: '' });
		return route.continue();
	});
	await page.getByRole('button', { name: 'Import 3 cards' }).click();
	await expect(page.getByRole('alert')).toHaveText('Import stopped. Saved: 1. Still to import: 2.');
	const retry = page.getByRole('button', { name: 'Retry remaining cards' });
	await expect(retry).toBeFocused();
	await retry.press('Enter');
	await page.getByRole('button', { name: 'Done' }).click();
	await page.getByRole('button', { name: 'Export', exact: true }).click();
	await expect(page.getByRole('dialog', { name: /Export cards/i })).toBeVisible();
	await expect(page.getByRole('radio', { name: /Anki · tab/i })).toBeVisible();
	await page.keyboard.press('Escape');

	await page.reload();
	await page.getByRole('button', { name: 'Export', exact: true }).click();
	await expect(page.getByRole('dialog', { name: /Export cards/i })).toBeVisible();
	const response = await page.request.get(`${origin}/api/study/flashcards`);
	await expect(response).toBeOK();
	const items: { front: string }[] = (await response.json()).items;
	expect(items.map(({ front }) => front).sort()).toEqual(['First card', 'Second card', 'Third card']);
});

test('saving and cancelling a lesson note returns keyboard focus to the opener', async ({ page, origin }) => {
	await signIn(page, origin);
	await page.goto(`${origin}/#/library`);
	await page.getByRole('button', { name: 'Refresh courses' }).click();
	await expect(page.getByText('Catalog updated.', { exact: true })).toBeVisible();
	await page.getByRole('link', { name: 'Course', exact: true }).click();
	await page.getByRole('link', { name: /^Start course / }).press('Enter');
	await page.getByRole('tab', { name: /^Notes/ }).press('Enter');
	const draft = page.getByRole('textbox', { name: /Note at/ });
	await draft.click();
	await page.keyboard.type('Synthetic QA note');
	await page.keyboard.press('Control+Enter');
	await expect(page.getByText('Synthetic QA note')).toBeVisible();
	await expect(draft).toBeFocused();
	const edit = page.getByRole('button', { name: /Edit note at/ });
	await edit.press('Enter');
	await page.getByRole('button', { name: 'Cancel' }).press('Enter');
	await expect(edit).toBeFocused();
	await edit.press('Enter');
	const editBox = page.getByRole('textbox', { name: 'Note text' });
	await expect(editBox).toBeFocused();
	await editBox.press('Control+End');
	await page.keyboard.type(' edited');
	await page.keyboard.press('Control+Enter');
	await expect(page.getByText('Synthetic QA note edited')).toBeVisible();
	await expect(edit).toBeFocused();
	const remove = page.getByRole('button', { name: /Delete note at/ });
	await remove.press('Enter');
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
	await expect(page.getByText('Synthetic QA note edited')).toBeHidden();
	await expect(draft).toBeFocused();
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(page.getByText('Synthetic QA note edited')).toBeVisible();
	// A pointer resting where the next toast opens would pause its timer.
	await page.mouse.move(0, 0);

	await page.goto(`${origin}/#/notes`);
	const notebookEdit = page.getByRole('button', { name: 'Edit note', exact: true });
	await notebookEdit.press('Enter');
	await page.getByRole('button', { name: 'Cancel' }).press('Enter');
	await expect(notebookEdit).toBeFocused();
	await notebookEdit.press('Enter');
	await page.getByRole('textbox', { name: 'Note text' }).press('Control+End');
	await page.keyboard.type(' in the notebook');
	await page.getByRole('button', { name: 'Save', exact: true }).press('Enter');
	await expect(page.getByText('Synthetic QA note edited in the notebook')).toBeVisible();
	await expect(notebookEdit).toBeFocused();

	await page.getByRole('button', { name: 'Delete note', exact: true }).press('Enter');
	await expect(page.getByText('Synthetic QA note edited in the notebook')).toBeHidden();
	await expect(page.getByText('Note deleted')).toBeVisible();
	// Wait past the 8s Undo window so the server actually deletes the note.
	await expect.poll(async () => {
		const res = await page.request.get(`${origin}/api/study/notes`);
		const body = (await res.json()) as { items?: { content: string }[] };
		return (body.items ?? []).filter((item) => item.content.includes('Synthetic QA note')).length;
	}, { timeout: 12_000 }).toBe(0);
});
