import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './error-boundary';

afterEach(cleanup);

describe('ErrorBoundary', () => {
	it('shows the fallback for a throwing child and Retry recovers', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		let broken = true;
		const Child = () => { if (broken) throw new Error('boom'); return <p>ok</p>; };
		render(<ErrorBoundary><Child /></ErrorBoundary>);
		expect(screen.getByText('This part failed to load')).toBeTruthy();
		broken = false;
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		expect(screen.getByText('ok')).toBeTruthy();
	});
});
