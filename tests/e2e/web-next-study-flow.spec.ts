import { expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { TINY_WEBM_BASE64 } from './fixtures/tiny-webm';
import { chooseSettingsSection, createTest, setTheme, signIn } from './web-next-support';

const test = createTest(async (course) => {
	const lesson = join(course, '01 Module');
	await mkdir(lesson, { recursive: true });
	await writeFile(join(lesson, 'Capture.webm'), Buffer.from(TINY_WEBM_BASE64, 'base64'));
});

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

for (const [locale, theme] of [['en', 'light'], ['en', 'dark'], ['pt-BR', 'light'], ['pt-BR', 'dark']] as const) {
	test(`study and update history by touch (${locale}, ${theme})`, async ({ page, origin, libraryDir }) => {
		const pt = locale === 'pt-BR';
		await writeFile(join(dirname(libraryDir), 'update-history.json'), JSON.stringify([
			{ status: 'rollback', from: '0.9.6', to: '0.9.7', timestamp: '2026-11-28T22:44:24Z', message: 'Raw Docker diagnostic' },
		]));
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await signIn(page, origin);
		await page.goto(`${origin}/#/library`);
		await page.getByRole('button', { name: 'Library options' }).tap();
		await page.getByRole('menuitem', { name: 'Refresh courses' }).tap();
		await expect(page.getByText('Catalog updated.', { exact: true })).toBeVisible();
		if (theme === 'dark') {
			const englishNav = page.getByRole('navigation', { name: 'Sections' });
			await englishNav.getByRole('link', { name: 'You' }).tap();
			await page.getByRole('button', { name: 'Switch to the dark theme' }).tap();
			await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
			await englishNav.getByRole('link', { name: 'Library' }).tap();
		}
		if (pt) {
			await page.goto(`${origin}/#/settings`);
			await page.getByRole('combobox', { name: 'Language' }).tap();
			await page.getByRole('option', { name: 'Português (Brasil)' }).tap();
			await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
			await page.goto(`${origin}/#/library`);
		}
		await page.getByRole('link', { name: 'Course', exact: true }).tap();
		await page.getByRole('link', { name: pt ? 'Começar curso' : 'Start course' }).tap();
		await expect(page.getByRole('heading', { level: 1, name: 'Capture' })).toBeVisible();
		await page.getByRole('button', { name: pt ? 'Reproduzir' : 'Play', exact: true }).tap();
		await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0);
		await page.getByRole('button', { name: pt ? 'Marcar como concluída' : 'Mark as completed' }).tap();
		await expect(page.getByRole('button', { name: pt ? 'Concluída' : 'Completed', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await page.getByRole('tab', { name: pt ? /^Notas/ : /^Notes/ }).tap();
		await page.getByRole('button', { name: pt ? 'Nova nota' : 'New note', exact: true }).tap();
		const field = page.getByRole('textbox', { name: pt ? /Nota em/ : /Note at/ });
		await field.fill('Synthetic QA note');
		await page.getByRole('button', { name: pt ? 'Salvar nota' : 'Save note' }).tap();
		await expect(page.getByText('Synthetic QA note')).toBeVisible();
		const search = page.getByRole('button', { name: pt ? 'Buscar' : 'Search', exact: true });
		await search.tap();
		await expect(page.getByRole('combobox', { name: pt ? 'Buscar notas, cursos e aulas' : 'Search notes, courses and lessons' })).toBeFocused();
		await page.getByRole('button', { name: pt ? 'Fechar busca' : 'Close search' }).tap();
		await expect(page.getByRole('heading', { level: 1, name: 'Capture' })).toBeVisible();

		await page.getByRole('button', { name: pt ? /^Virar cartão da nota/ : /^Make card from note/ }).tap();
		await page.getByLabel(pt ? 'Frente: pergunta ou conceito' : 'Front: question or concept').fill('Synthetic QA question');
		await page.getByRole('button', { name: pt ? 'Criar cartão' : 'Create card' }).tap();
		await expect(page.getByRole('region', { name: pt ? 'Nesta aula' : 'In this lesson' }).getByText('Synthetic QA question', { exact: true })).toBeVisible();

		await page.getByRole('navigation', { name: pt ? 'Caminho' : 'Breadcrumb' }).getByRole('link', { name: 'Course' }).tap();
		const nav = page.getByRole('navigation', { name: pt ? 'Seções' : 'Sections' });
		await nav.getByRole('link', { name: pt ? 'Você' : 'You' }).tap();
		await page.getByRole('main').getByRole('link', { name: pt ? 'Notas' : 'Notes' }).tap();
		await page.getByRole('searchbox', { name: pt ? 'Buscar notas' : 'Search notes', exact: true }).fill('synthetic');
		await expect(page.getByText('Synthetic QA note')).toBeVisible();
		await nav.getByRole('link', { name: pt ? 'Progresso' : 'Progress' }).tap();
		await page.getByRole('main').getByRole('link', { name: pt ? 'Histórico de aulas' : 'Watch history' }).tap();
		await expect(page.getByRole('heading', { level: 1, name: pt ? 'Histórico de aulas' : 'Watch history' })).toBeVisible();
		await nav.getByRole('link', { name: pt ? 'Revisão' : 'Review' }).tap();
		await page.getByRole('link', { name: pt ? /^Revisar (agora|os \d+)/ : /^Review all \d+/ }).tap();
		await expect(page.getByRole('heading', { level: 1, name: 'Synthetic QA question' })).toBeVisible();
		await page.getByRole('button', { name: pt ? 'Mostrar resposta' : 'Show answer' }).tap();
		await expect(page.getByText('Synthetic QA note', { exact: true }).first()).toBeVisible();
		await page.getByRole('button', { name: pt ? /Bom/ : /Good/ }).tap();
		await expect(page.getByRole('heading', { level: 1, name: pt ? 'Revisão de hoje feita' : 'Session done' })).toBeVisible();
		await page.getByRole('button', { name: pt ? 'Voltar à Revisão' : 'Back to Review' }).tap();

		await nav.getByRole('link', { name: pt ? 'Você' : 'You' }).tap();
		await page.getByRole('main').getByRole('link', { name: pt ? 'Configurações' : 'Settings' }).tap();
		await chooseSettingsSection(page, pt ? 'Atualizações' : 'Updates');
		await page.getByText(pt ? 'Histórico de atualizações (1)' : 'Update history (1)', { exact: true }).tap();
		await expect(page.getByText(pt ? 'Revertido' : 'Rolled back', { exact: true })).toBeVisible();
		await expect(page.getByText('Raw Docker diagnostic')).toHaveCount(0);
	});
}

test('saving and cancelling a lesson note returns keyboard focus to the opener', async ({ page, origin }) => {
	await signIn(page, origin);
	await page.goto(`${origin}/#/library`);
	await page.getByRole('button', { name: 'Library options' }).click();
	await page.getByRole('menuitem', { name: 'Refresh courses' }).click();
	await expect(page.getByText('Catalog updated.', { exact: true })).toBeVisible();
	await page.getByRole('link', { name: 'Course', exact: true }).click();
	await page.getByRole('link', { name: /^Start course / }).press('Enter');
	await expect(page.getByRole('heading', { level: 1, name: 'Capture' })).toBeVisible();
	await page.getByRole('tablist', { name: 'Lesson tools' }).getByRole('tab', { name: /^Notes/ }).press('Enter');
	const draft = page.getByRole('textbox', { name: /Note at/ });
	await expect(draft).toHaveCount(0);
	await page.getByRole('button', { name: 'New note', exact: true }).press('Enter');
	await expect(draft).toBeFocused();
	await page.keyboard.type('Synthetic QA note');
	const close = page.getByRole('button', { name: 'Close editor' });
	await close.press('Enter');
	await expect(draft).toHaveCount(0);
	const resume = page.getByRole('button', { name: 'Continue draft' });
	await expect(resume).toBeFocused();
	await resume.press('Enter');
	await expect(draft).toBeFocused();
	await expect(draft).toHaveValue('Synthetic QA note');
	await page.keyboard.press('Control+Enter');
	await expect(page.getByText('Synthetic QA note')).toBeVisible();
	await expect(draft).toBeFocused();
	const edit = page.getByRole('button', { name: /Edit note at/ });
	await edit.press('Enter');
	await page.getByRole('button', { name: 'Cancel' }).press('Enter');
	await expect(edit).toBeFocused();
	await edit.press('Enter');
	await expect(page.getByRole('textbox', { name: 'Note text' })).toBeFocused();
	await page.keyboard.press('End');
	await page.keyboard.type(' edited');
	await page.keyboard.press('Control+Enter');
	await expect(page.getByText('Synthetic QA note edited')).toBeVisible();
	await expect(edit).toBeFocused();
	const remove = page.getByRole('button', { name: /Delete note at/ });
	await remove.press('Enter');
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
	await expect(page.getByText('Synthetic QA note edited')).toBeHidden();
	await expect(page.getByRole('button', { name: 'Close editor' })).toBeFocused();
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(page.getByText('Synthetic QA note edited')).toBeVisible();
	// A pointer resting where the next toast opens would pause its timer.
	await page.mouse.move(0, 0);

	await page.goto(`${origin}/#/notes`);
	// On a phone every action of a note is behind one menu button.
	const actions = page.getByRole('button', { name: 'Item actions', exact: true });
	const choose = async (name: string) => {
		await actions.press('Enter');
		await page.getByRole('menuitem', { name, exact: true }).press('Enter');
	};
	await choose('Edit');
	await page.getByRole('button', { name: 'Cancel' }).press('Enter');
	await expect(actions).toBeFocused();
	await choose('Edit');
	await page.getByRole('textbox', { name: 'Note text' }).press('Control+End');
	await page.keyboard.type(' in the notebook');
	await page.getByRole('button', { name: 'Save', exact: true }).press('Enter');
	await expect(page.getByText('Synthetic QA note edited in the notebook')).toBeVisible();
	await expect(actions).toBeFocused();

	await choose('Delete');
	await expect(page.getByText('Synthetic QA note edited in the notebook')).toBeHidden();
	await expect(page.getByText('Note deleted')).toBeVisible();
	// Wait past the 8s Undo window so the server actually deletes the note.
	await expect.poll(async () => {
		const res = await page.request.get(`${origin}/api/study/notes`);
		const body = (await res.json()) as { items?: { content: string }[] };
		return (body.items ?? []).filter((item) => item.content.includes('Synthetic QA note')).length;
	}, { timeout: 12_000 }).toBe(0);
});
