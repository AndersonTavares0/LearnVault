import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CoverArt } from './cover-art';

afterEach(cleanup);
const slot = (el: Element | null) => el?.className.match(/cover-g\d+/)?.[0];

describe('CoverArt', () => {
	it('sets the course title and lesson count in the serif, with no monogram', () => {
		const { container } = render(<CoverArt title="Rust from Zero" total={4} />);
		expect(container.textContent).toBe('Rust from Zero4 lessons');
		expect(container.querySelector('p')?.className).toContain('--font-reading');
	});

	it('uses the singular for one lesson and omits the count for none', () => {
		const one = render(<CoverArt title="Intro" total={1} />);
		expect(one.container.textContent).toContain('1 lesson');
		one.unmount();
		expect(render(<CoverArt title="Intro" total={0} />).container.textContent).toBe('Intro');
	});

	it('keeps the same gradient slot for the same course', () => {
		const a = render(<CoverArt title="Rust from Zero" courseId="c1" total={4} />);
		const b = render(<CoverArt title="Rust from Zero" courseId="c1" total={4} />);
		expect(slot(a.container.firstElementChild)).toBe(slot(b.container.firstElementChild));
		expect(slot(a.container.firstElementChild)).toMatch(/^cover-g\d$/);
	});

	it('never draws a single centred letter, even on small thumbnails', () => {
		const { container } = render(<CoverArt title="Rust from Zero" total={4} compact />);
		expect(container.textContent).toBe('');
	});

	it('clamps and safely wraps very long titles', () => {
		const title = 'Supercalifragilisticexpialidocious'.repeat(6) + ' ' + 'palavra '.repeat(40);
		const p = render(<CoverArt title={title} total={9} />).container.querySelector('p');
		expect(p?.className).toContain('line-clamp-4');
		expect(p?.className).toContain('break-words');
		expect(p?.style.overflowWrap).toBe('anywhere');
	});

	it('honours an explicit slot instead of the hash', () => {
		const { container } = render(<CoverArt title="Languages" total={0} slot={7} />);
		expect(slot(container.firstElementChild)).toBe('cover-g7');
	});
});
