import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AppearanceSettings } from '@/pages/settings/appearance';
import { DEFAULT_APPEARANCE, resetAppearance } from '@/lib/appearance';

afterEach(() => {
	cleanup();
	resetAppearance(window.localStorage);
});

const root = document.documentElement;
const group = (name: string) => within(screen.getByRole('group', { name }));
const saved = () => JSON.parse(localStorage.getItem('learnvault-appearance') ?? '{}');
const press = (name: string, option: string) => fireEvent.click(group(name).getByRole('button', { name: option }));

describe('AppearanceSettings', () => {
	it.each([
		['Surface palette', 'Cool stone', 'surface', 'stone'],
		['Surface palette', 'Crisp contrast', 'surface', 'crisp'],
		['Surface palette', 'Kindle sepia', 'surface', 'sepia'],
		['Corners', 'Square', 'radius', 'square'],
		['Corners', 'Round', 'radius', 'round'],
		['Card style', 'Elevated', 'cardStyle', 'elevated'],
		['Card style', 'Soft fill', 'cardStyle', 'soft'],
		['Density', 'Compact', 'density', 'compact'],
		['Page width', 'Wide', 'pageWidth', 'wide'],
		['Text size', 'Large', 'textSize', 'large'],
		['Text size', 'Extra large', 'textSize', 'xlarge'],
		['Text size', 'Small', 'textSize', 'small'],
		['Default My learning view', 'List', 'homeLayout', 'list'],
		['Course content in a lesson', 'On the left', 'sidebar', 'left']
	] as const)('%s → %s applies and saves %s=%s', (legend, option, key, expected) => {
		render(<AppearanceSettings />);
		press(legend, option);
		expect(root.dataset[key]).toBe(expected);
		expect(saved()[key]).toBe(expected);
		expect(group(legend).getByRole('button', { name: option }).getAttribute('aria-pressed')).toBe('true');
	});

	it.each([['All sans-serif', 'modern'], ['System font', 'system'], ['Reading serif', 'serif']])('Font → %s saves font=%s', async (option, expected) => {
		render(<AppearanceSettings />);
		const trigger = screen.getByRole('combobox', { name: 'Font' });
		fireEvent.keyDown(trigger, { key: 'ArrowDown' });
		const item = await screen.findByRole('option', { name: option });
		fireEvent.pointerDown(item);
		fireEvent.mouseDown(item);
		fireEvent.pointerUp(item);
		fireEvent.mouseUp(item);
		fireEvent.click(item);
		expect(root.dataset.font).toBe(expected);
		expect(saved().font).toBe(expected);
	});

	it('saves the reading background as the reader theme of the signed-in person', () => {
		render(<AppearanceSettings userId="u1" />);
		press('Reading background', 'Night');
		const stored = Object.entries(localStorage).find(([key]) => key.includes('u1'));
		expect(JSON.parse(stored![1]).pdfTheme).toBe('night');
		expect(group('Reading background').getByRole('button', { name: 'Night' }).getAttribute('aria-pressed')).toBe('true');
	});

	it('marks only the current option of a group as pressed', () => {
		render(<AppearanceSettings />);
		const pressed = group('Density').getAllByRole('button').filter((button) => button.getAttribute('aria-pressed') === 'true');
		expect(pressed.map((button) => button.textContent)).toEqual(['Comfortable']);
	});

	it('switches between light and dark and keeps the accent readable in each', () => {
		render(<AppearanceSettings />);
		press('Theme', 'Dark');
		expect(root.dataset.theme).toBe('dark');
		expect(root.style.getPropertyValue('--brand')).toBe('#E9EAEB');
		press('Theme', 'Light');
		expect(root.dataset.theme).toBe('light');
		expect(root.style.getPropertyValue('--brand')).toBe('#2A2B2E');
	});

	it('follows the reward colour choice', () => {
		render(<AppearanceSettings />);
		press('Theme', 'Light');
		press('Rewards (streak, XP, badges)', 'Same as accent');
		expect(root.style.getPropertyValue('--reward')).toBe('var(--brand-ink)');
		expect(root.style.getPropertyValue('--reward-fill')).toBe('var(--brand)');
		press('Rewards (streak, XP, badges)', 'Amber');
		expect(root.style.getPropertyValue('--reward')).toBe('#8A5A00');
		expect(root.style.getPropertyValue('--reward-fill')).toBe('#8A5A00');
	});

	it.each([
		['Continue learning row', 'showContinue'],
		['Weekly goal', 'showGoal'],
		['Streak', 'showStreak'],
		['Level and XP', 'showXp'],
		['Badges', 'showBadges'],
		['Bookmarks', 'showBookmarks'],
		['Course progress bars', 'showProgress'],
		['Course categories', 'showCategories']
	] as const)('the %s toggle saves %s', (label, key) => {
		render(<AppearanceSettings />);
		const box = screen.getByRole('switch', { name: label }) as HTMLInputElement;
		expect(box.checked).toBe(true);
		fireEvent.click(box);
		expect(saved()[key]).toBe(false);
		fireEvent.click(box);
		expect(saved()[key]).toBe(true);
	});

	it('uses a custom colour only when it is a full #RRGGBB value', () => {
		render(<AppearanceSettings />);
		const swatch = screen.getByLabelText('Pick a color');
		expect(swatch.className).toContain('ring-1');
		expect(swatch.className).toContain('ring-border');
		const field = screen.getByLabelText('Your own color');
		const use = screen.getByRole('button', { name: 'Use this color' }) as HTMLButtonElement;
		fireEvent.change(field, { target: { value: '#12' } });
		expect(use.disabled).toBe(true);
		fireEvent.change(field, { target: { value: '#27ae60' } });
		expect(use.disabled).toBe(false);
		fireEvent.click(use);
		expect(saved().accent).toBe('#27AE60');
		expect(screen.getByText('In use: #27AE60.')).toBeTruthy();
	});

	it('explains when a light custom colour is darkened for white text', () => {
		render(<AppearanceSettings />);
		press('Theme', 'Light');
		fireEvent.change(screen.getByLabelText('Your own color'), { target: { value: '#FFEE00' } });
		expect(screen.getByText(/too light for white text/)).toBeTruthy();
	});

	it('toggles reduced motion cleanly on the root element', () => {
		render(<AppearanceSettings />);
		const toggle = screen.getByRole('switch', { name: 'Reduce motion & animations' }) as HTMLInputElement;
		expect(toggle.checked).toBe(false);
		fireEvent.click(toggle);
		expect(root.dataset.motion).toBe('reduced');
		expect(saved().reduceMotion).toBe(true);
	});

	it('resets every choice, the custom field and the saved value', () => {
		render(<AppearanceSettings />);
		press('Density', 'Compact');
		fireEvent.change(screen.getByLabelText('Your own color'), { target: { value: '#27AE60' } });
		fireEvent.click(screen.getByRole('button', { name: 'Use this color' }));
		fireEvent.click(screen.getByRole('button', { name: 'Reset to the default look' }));
		expect(root.dataset.density).toBe(DEFAULT_APPEARANCE.density);
		expect((screen.getByLabelText('Your own color') as HTMLInputElement).value).toBe(DEFAULT_APPEARANCE.accent);
		expect(localStorage.getItem('learnvault-appearance')).toBeNull();
	});
});
