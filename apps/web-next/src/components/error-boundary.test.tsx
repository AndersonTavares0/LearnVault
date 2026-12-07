import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './error-boundary';

afterEach(cleanup);

describe('ErrorBoundary', () => {
	it('shows the fallback for a throwing child and Try again recovers', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		let broken = true;
		const Child = () => { if (broken) throw new Error('boom'); return <p>ok</p>; };
		render(<MemoryRouter><ErrorBoundary><Child /></ErrorBoundary></MemoryRouter>);
		expect(screen.getByText('This part failed to load')).toBeTruthy();
		expect(screen.getByText('Technical details')).toBeTruthy();
		expect(screen.getByText('boom')).toBeTruthy();
		broken = false;
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(screen.getByText('ok')).toBeTruthy();
	});
});
