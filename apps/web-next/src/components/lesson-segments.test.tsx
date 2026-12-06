import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { contrast } from '@/lib/appearance';
import { LessonSegments } from './lesson-segments';

afterEach(cleanup);

describe('LessonSegments', () => {
	it('draws one segment per lesson with its state and an accessible total', () => {
		render(<LessonSegments done={1} total={4} current={1} />);
		const bar = screen.getByRole('progressbar', { name: '1 of 4 lessons done' });
		expect([...bar.children].map((segment) => segment.getAttribute('data-state'))).toEqual(['done', 'current', 'pending', 'pending']);
	});

	it('follows explicit states when lessons were finished out of order', () => {
		render(<LessonSegments done={1} total={3} states={['pending', 'current', 'done']} />);
		expect([...screen.getByRole('progressbar').children].map((segment) => segment.getAttribute('data-state'))).toEqual(['pending', 'current', 'done']);
	});

	it('falls back to a single bar for very long courses', () => {
		render(<LessonSegments done={10} total={120} />);
		expect(screen.getByRole('progressbar').querySelectorAll('[data-state]')).toHaveLength(0);
	});

	it('keeps the tall header track at 8px and the track token at 3:1 in light and dark', () => {
		render(<LessonSegments done={0} total={3} tall />);
		const bar = screen.getByRole('progressbar');
		expect(bar.className).toContain('h-2');
		expect([...bar.children].every((segment) => segment.className.includes('h-2') && segment.className.includes('--track'))).toBe(true);
		const css = readFileSync(resolve(process.cwd(), 'src/styles/app.css'), 'utf8');
		const tokens = [...css.matchAll(/--track: (#[0-9A-Fa-f]{6})/g)].map((m) => m[1]);
		expect(tokens).toHaveLength(4);
		for (const [track, bg] of [[tokens[0], '#F7F7F5'], [tokens[0], '#FFFFFF'], [tokens[2], '#F7F7F5'], [tokens[1], '#1C1D1F'], [tokens[1], '#232527'], [tokens[3], '#1C1D1F'], [tokens[3], '#232527']]) expect(contrast(track, bg)).toBeGreaterThanOrEqual(3);
	});
});
