import { describe, expect, it, vi } from 'vitest';
import { ACCENT_PRESETS, applyAppearance, appearanceStore, DEFAULT_APPEARANCE, SURFACES, SURFACE_SWATCHES, contrast, darkAccent, loadAppearance, parseAppearance, readAppearance, readableAccent, updateAppearance } from '@/lib/appearance';

describe('appearance', () => {
	it('falls back to the defaults for anything missing or invalid', () => {
		expect(parseAppearance(null)).toEqual(DEFAULT_APPEARANCE);
		expect(parseAppearance({ accent: 'red', radius: 'huge', showStreak: 'yes' })).toEqual(DEFAULT_APPEARANCE);
		expect(parseAppearance({ accent: '#c2185b', radius: 'round', showStreak: false })).toMatchObject({ accent: '#C2185B', radius: 'round', showStreak: false });
	});

	it('reads unreadable storage as the defaults', () => {
		expect(readAppearance({ getItem: () => { throw new Error('denied'); } })).toEqual(DEFAULT_APPEARANCE);
		expect(readAppearance({ getItem: () => '{bad json' })).toEqual(DEFAULT_APPEARANCE);
	});

	it('keeps every preset readable under white text', () => {
		for (const preset of ACCENT_PRESETS) expect(contrast('#FFFFFF', readableAccent(preset.hex)), preset.id).toBeGreaterThanOrEqual(4.5);
	});

	it('darkens a colour that is too light until white text reads on it', () => {
		const adjusted = readableAccent('#FFE066');
		expect(adjusted).not.toBe('#FFE066');
		expect(contrast('#FFFFFF', adjusted)).toBeGreaterThanOrEqual(4.5);
	});

	it('applies a change to <html> and saves it', () => {
		const root = document.createElement('html');
		const saved = new Map<string, string>();
		const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value), removeItem: (key: string) => void saved.delete(key) } as unknown as Storage;
		updateAppearance({ theme: 'light', accent: '#6A32C9', radius: 'round', density: 'compact' }, storage, root);
		expect(root.style.getPropertyValue('--brand')).toBe('#6A32C9');
		expect(root.dataset.radius).toBe('round');
		expect(root.dataset.density).toBe('compact');
		expect(JSON.parse(saved.get('learnvault-appearance')!)).toMatchObject({ accent: '#6A32C9' });
	});

	it('publishes a new snapshot when the system theme changes', () => {
		const root = document.createElement('html');
		let dark = false;
		let changed = () => {};
		const matchMedia = vi.fn().mockImplementation(() => ({
			matches: dark,
			media: '(prefers-color-scheme: dark)',
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => { changed = listener as unknown as () => void; },
			removeEventListener: () => {},
			dispatchEvent: () => false
		}) as MediaQueryList);
		vi.stubGlobal('matchMedia', matchMedia);
		const unsubscribe = appearanceStore.subscribe(() => {});
		loadAppearance({ getItem: () => JSON.stringify({ ...DEFAULT_APPEARANCE, theme: 'system' }) } as unknown as Storage, root);
		dark = true;
		let notifications = 0;
		const stop = appearanceStore.subscribe(() => { notifications += 1; });
		changed();
		expect(root.dataset.theme).toBe('dark');
		expect(notifications).toBe(1);
		stop();
		unsubscribe();
		vi.unstubAllGlobals();
	});
});

describe('brand palette', () => {
	it('defaults to the graphite accent: graphite on neutral paper and near-white on graphite', () => {
		expect(DEFAULT_APPEARANCE).toMatchObject({ theme: 'system', surface: 'paper', accent: '#2A2B2E', reward: 'accent' });
		expect(ACCENT_PRESETS[0]).toMatchObject({ id: 'ink', hex: '#2A2B2E', dark: '#E9EAEB' });
		expect(darkAccent('#2A2B2E')).toBe('#E9EAEB');
		expect(darkAccent('#2353B8')).toBe('#7AA2F7');
		expect(darkAccent('#B2472D')).toBe('#F08A6B');
		expect(contrast('#FFFFFF', readableAccent('#2353B8'))).toBeGreaterThanOrEqual(4.5);
		expect(contrast('#FFFFFF', readableAccent('#B2472D'))).toBeGreaterThanOrEqual(4.5);
	});

	it('keeps white text on ink and the brass accent on graphite above 4.5:1', () => {
		expect(contrast('#FFFFFF', readableAccent('#2A2B2E'))).toBeGreaterThanOrEqual(4.5);
		const accent = darkAccent(DEFAULT_APPEARANCE.accent);
		expect(contrast('#26282B', accent)).toBeGreaterThanOrEqual(4.5);
		expect(contrast('#1B1C1D', accent)).toBeGreaterThanOrEqual(4.5);
		expect(contrast('#26282B', darkAccent('#222222'))).toBeGreaterThanOrEqual(4.5);
	});

	it('gives the reward colour at least 3:1 as a graphic on every surface, light and dark', () => {
		for (const surface of SURFACES) {
			expect(contrast('#8A5A00', SURFACE_SWATCHES[surface].light), `${surface} light`).toBeGreaterThanOrEqual(3);
			expect(contrast('#E0AD4A', SURFACE_SWATCHES[surface].dark), `${surface} dark`).toBeGreaterThanOrEqual(3);
		}
	});

	it.each(['light', 'dark'] as const)('keeps small amber reward text at least 4.5:1 on its %s tint', (theme) => {
		const root = document.createElement('html');
		applyAppearance({ ...DEFAULT_APPEARANCE, reward: 'amber', theme }, root);
		expect(contrast(root.style.getPropertyValue('--reward'), root.style.getPropertyValue('--reward-tint'))).toBeGreaterThanOrEqual(4.5);
	});

	it('puts ink on the gold reward fill, the higher-contrast choice on each page', () => {
		// The text colour on the fill is not used by any component today. On the light page the gold is
		// only 4.4:1 under ink, which is enough for large text and UI parts but not for body text, so it
		// must not carry small text; it still beats white (4.0:1).
		expect(contrast('#1B1C1D', '#E0AD4A')).toBeGreaterThanOrEqual(4.5);
		expect(contrast('#FFFFFF', '#8A5A00')).toBeGreaterThanOrEqual(4.5);
	});

	it('tints the light page from graphite for the ink accent, and from the accent itself for every other colour', () => {
		const root = document.createElement('html');
		applyAppearance(parseAppearance({ accent: '#2A2B2E', theme: 'light' }), root);
		expect(root.style.getPropertyValue('--brand')).toBe('#2A2B2E');
		expect(root.style.getPropertyValue('--brand-tone')).toBe('#2A2B2E');
		applyAppearance(parseAppearance({ accent: '#2A2B2E', theme: 'dark' }), root);
		expect(root.style.getPropertyValue('--brand-tone')).toBe(root.style.getPropertyValue('--brand'));
		applyAppearance(parseAppearance({ accent: '#27508F', theme: 'light' }), root);
		expect(root.style.getPropertyValue('--brand-tone')).toBe('#27508F');
	});
});

describe('trimmed palettes', () => {
	it('maps a saved green or petrol accent preset to the default accent', () => {
		for (const hex of ['#2F6B3F', '#6FBF86', '#115E59', '#4EC0B3']) expect(readAppearance({ getItem: () => JSON.stringify({ accent: hex }) }).accent, hex).toBe(DEFAULT_APPEARANCE.accent);
	});

	it('offers exactly five surfaces and four accents, ink first', () => {
		expect([...SURFACES]).toEqual(['paper', 'warm', 'stone', 'crisp', 'sepia']);
		expect(ACCENT_PRESETS.map((preset) => preset.id)).toEqual(['ink', 'cobalt', 'terracotta', 'plum']);
	});

	it('falls back to the default surface when a removed one was saved', () => {
		for (const surface of ['lamplight', 'sage', 'nord', 'rose', 'solarized']) {
			expect(readAppearance({ getItem: () => JSON.stringify({ surface, accent: '#2353B8' }) }).surface, surface).toBe('paper');
		}
	});

	it('keeps the hex of a removed accent preset as a free colour, readable on both pages', () => {
		for (const hex of ['#5C4229', '#A5540A', '#27508F', '#12736E', '#4A4F5C']) {
			const saved = readAppearance({ getItem: () => JSON.stringify({ accent: hex }) });
			expect(saved.accent).toBe(hex);
			const root = document.createElement('html');
			applyAppearance({ ...saved, theme: 'light' }, root);
			expect(contrast('#FFFFFF', root.style.getPropertyValue('--brand')), hex).toBeGreaterThanOrEqual(4.5);
			applyAppearance({ ...saved, theme: 'dark' }, root);
			expect(contrast('#26282B', root.style.getPropertyValue('--brand')), hex).toBeGreaterThanOrEqual(4.5);
		}
	});

	it('keeps every remaining preset readable on the raised dark panel', () => {
		for (const preset of ACCENT_PRESETS) expect(contrast('#26282B', darkAccent(preset.hex)), preset.id).toBeGreaterThanOrEqual(4.5);
	});
});
