import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '@/lib/i18n';
import { CardFace } from './card-face';

afterEach(() => {
	cleanup();
	setLocale('en');
});

describe('CardFace', () => {
	it('renders headings, lists, code blocks, and inline formatting safely without HTML', () => {
		const { container } = render(
			<CardFace
				text={[
					'## Summary',
					'',
					'Use **bold**, *italic*, __underline__, and `Drop`.',
					'- first',
					'- second',
					'',
					'```rs',
					'let x = **literal**;',
					'```',
					'',
					'<img src=x onerror=alert(1)>'
				].join('\n')}
			/>
		);

		expect(screen.getByRole('heading', { name: 'Summary' })).toBeTruthy();
		expect(screen.getByText('bold').className).toContain('font-bold');
		expect(screen.getByText('italic').className).toContain('italic');
		expect(screen.getByText('underline').className).toContain('underline');
		expect(screen.getByText('Drop').tagName).toBe('CODE');
		expect(screen.getAllByRole('listitem').map((el) => el.textContent)).toEqual(['first', 'second']);
		expect(screen.getByText('let x = **literal**;').closest('pre')).toBeTruthy();
		expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
		expect(container.querySelector('img')).toBeNull();
	});

	it('renders Cloze deletions as blank pills with localized screen-reader text when unrevealed', () => {
		render(<CardFace text="The {{c1::mitochondria}} creates {{c2::ATP::energy}}." revealed={false} />);

		const ellipsis = screen.getByText('[…]');
		const hintPill = screen.getByText('[energy]');
		expect(ellipsis.parentElement?.className).toContain('border-dashed');
		expect(ellipsis.parentElement?.className).toContain('border-border-strong');
		expect(hintPill.parentElement?.className).toContain('border-b-2');
		expect(screen.getByText('Blank 1')).toBeTruthy();
		expect(screen.getByText('Blank 2, hint: energy')).toBeTruthy();
		expect(screen.queryByText('mitochondria')).toBeNull();
		expect(screen.queryByText('ATP')).toBeNull();
	});

	it('localizes Cloze screen-reader text in pt-BR', () => {
		setLocale('pt-BR');
		render(<CardFace text="{{c1::Osmose::transporte}}" revealed={false} />);
		expect(screen.getByText('Lacuna 1, dica: transporte')).toBeTruthy();
	});

	it('renders revealed Cloze answers highlighted inline and keeps code literal', () => {
		render(
			<CardFace
				text={'The {{c1::**mitochondria**}} and `{{c2::literal}}` with {{c3::a * b}} and {{c4::c * d}}.'}
				revealed
			/>
		);

		const boldAnswer = screen.getByText('mitochondria');
		expect(boldAnswer.className).toContain('font-bold');
		const mark = boldAnswer.closest('mark');
		expect(mark?.className).toContain('italic');
		expect(mark?.className).toContain('border-b-2');
		expect(mark?.className).toContain('border-ink-blue');
		expect(mark?.className).toContain('text-ink-blue-text');

		expect(screen.getByText('{{c2::literal}}').tagName).toBe('CODE');
		expect(screen.getByText('a * b')).toBeTruthy();
		expect(screen.getByText('c * d')).toBeTruthy();
	});

	it('renders safe external links on cards, keeps #anchors as plain text, and preserves blocked links', () => {
		render(<CardFace text={'[Docs](https://example.com) and [Intro](#intro) and [Bad](javascript:alert(1))'} />);
		const link = screen.getByRole('link', { name: 'Docs' }) as HTMLAnchorElement;
		expect(link.href).toBe('https://example.com/');
		expect(link.target).toBe('_blank');
		expect(link.rel).toBe('noopener noreferrer');
		expect(screen.queryByRole('link', { name: 'Intro' })).toBeNull();
		expect(screen.getByText('Intro')).toBeTruthy();
		expect(screen.queryByRole('link', { name: 'Bad' })).toBeNull();
		expect(screen.getByText(/\[Bad\]\(javascript:alert\(1\)\)/)).toBeTruthy();
	});
});
