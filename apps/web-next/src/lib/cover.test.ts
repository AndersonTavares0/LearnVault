import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COVER_PALETTE_SIZE, coverIndex, selectCourseCoverSource } from './cover';

describe('cover palette slot', () => {
	it('is deterministic and ignores accents and case when only the title is known', () => {
		expect(coverIndex('c1', 'Física')).toBe(coverIndex('c1', 'Outro título'));
		expect(coverIndex(undefined, 'Física Quântica')).toBe(coverIndex(undefined, ' fisica quantica '));
	});

	it('stays in range and spreads courses over most of the palette', () => {
		const slots = new Set(Array.from({ length: 300 }, (_, i) => coverIndex(`course-${i}`, 'x')));
		for (const s of slots) expect(s).toBeLessThan(COVER_PALETTE_SIZE);
		expect(slots.size).toBeGreaterThanOrEqual(COVER_PALETTE_SIZE - 1);
	});
});

describe('course cover precedence', () => {
	it('prefers manual, then thumbnail, then generated', () => {
		expect(selectCourseCoverSource({ manualCoverUrl: 'cover://u', thumbnailUrl: 'blob:f' })).toBe('manual');
		expect(selectCourseCoverSource({ thumbnailUrl: 'blob:f' })).toBe('thumbnail');
		expect(selectCourseCoverSource({ manualCoverUrl: '', thumbnailUrl: null })).toBe('generated');
	});
});

/** oklch → relative luminance (Björn Ottosson's matrices, then WCAG). */
function luminance(value: string): number {
	const [L, C, h] = value.match(/oklch\(([\d.]+) ([\d.]+)(?: ([\d.]+))?\)/)!.slice(1).map(Number);
	const a = C * Math.cos((h * Math.PI) / 180), b = C * Math.sin((h * Math.PI) / 180);
	const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
	const lin = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map((v) => Math.min(1, Math.max(0, v)));
	return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}
const ratio = (x: string, y: string) => { const [p, q] = [luminance(x), luminance(y)].sort((u, v) => v - u); return (p + 0.05) / (q + 0.05); };

describe('generated cover contrast (reads the tokens in app.css)', () => {
	const css = readFileSync('src/styles/app.css', 'utf8');
	const stops = (dark: boolean) => [...css.matchAll(/^(:root\[data-theme="dark"\] )?\.cover-g(\d+) \{ --cover-from: (oklch\([^)]+\)); --cover-to: (oklch\([^)]+\)); \}$/gm)].filter((m) => Boolean(m[1]) === dark).map((m) => [m[3], m[4]]);
	const ink = (dark: boolean) => dark
		? [...css.matchAll(/data-theme="dark"\] \.cover-plate \{\s*--cover-ink: (oklch\([^)]+\));\s*--cover-sub: (oklch\([^)]+\))/g)][0].slice(1)
		: [...css.matchAll(/\.cover-plate \{\s*--cover-ink: (oklch\([^)]+\));\s*--cover-sub: (oklch\([^)]+\))/g)][0].slice(1);

	for (const dark of [false, true]) {
		it(`keeps title and footer at 4.5:1 or more on every pair (${dark ? 'dark' : 'light'})`, () => {
			const pairs = stops(dark);
			expect(pairs).toHaveLength(COVER_PALETTE_SIZE);
			for (const [from, to] of pairs) for (const text of ink(dark)) for (const stop of [from, to]) expect(ratio(text, stop), `${text} on ${stop}`).toBeGreaterThanOrEqual(4.5);
		});
	}
});
