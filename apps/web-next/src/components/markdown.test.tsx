import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Markdown } from './markdown';

afterEach(() => {
	cleanup();
});

describe('Markdown', () => {
	it('renders same-page #anchors as plain text so they never leave the hash route', () => {
		render(<Markdown text="See [Intro](#intro) and [Docs](https://example.com) and [Bad](javascript:alert(1))." />);
		expect(screen.queryByRole('link', { name: 'Intro' })).toBeNull();
		expect(screen.getByText('Intro')).toBeTruthy();
		expect((screen.getByRole('link', { name: 'Docs' }) as HTMLAnchorElement).href).toBe('https://example.com/');
		expect(screen.queryByRole('link', { name: 'Bad' })).toBeNull();
		expect(screen.getByText(/\[Bad\]\(javascript:alert\(1\)\)/)).toBeTruthy();
	});

	it('preserves numbered list start values and renders all nested child lists', () => {
		render(<Markdown text={'1. first\n\n2. second\n\n- parent\n    - bullet child\n  1. numbered child'} />);
		const lists = screen.getAllByRole('list');
		expect(lists[1].getAttribute('start')).toBe('2');
		expect(screen.getByText('bullet child')).toBeTruthy();
		expect(screen.getByText('numbered child')).toBeTruthy();
	});
});
