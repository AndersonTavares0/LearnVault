import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CoverArt } from './cover-art';

afterEach(cleanup);
const slot = (el: Element | null) => el?.className.match(/cover-g\d+/)?.[0];

describe('CoverArt', () => {
	it('sets only the course title, in the serif', () => {
		const { container } = render(<CoverArt title="Rust from Zero" />);
		expect(container.textContent).toBe('Rust from Zero');
		expect(container.querySelector('p')?.className).toContain('--font-reading');
	});

	it('keeps the same gradient slot for the same course', () => {
		const a = render(<CoverArt title="Rust from Zero" courseId="c1" />);
		const b = render(<CoverArt title="Rust from Zero" courseId="c1" />);
		expect(slot(a.container.firstElementChild)).toBe(slot(b.container.firstElementChild));
		expect(slot(a.container.firstElementChild)).toMatch(/^cover-g\d$/);
	});

	it('never draws a single centred letter, even on small thumbnails', () => {
		const { container } = render(<CoverArt title="Rust from Zero" compact />);
		expect(container.textContent).toBe('');
	});

	it('clamps and safely wraps very long titles', () => {
		const title = 'Supercalifragilisticexpialidocious'.repeat(6) + ' ' + 'palavra '.repeat(40);
		const p = render(<CoverArt title={title} />).container.querySelector('p');
		expect(p?.className).toContain('line-clamp-5');
		expect(p?.className).toContain('break-words');
		expect(p?.style.overflowWrap).toBe('anywhere');
	});
});
