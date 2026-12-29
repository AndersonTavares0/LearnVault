import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { Curriculum } from '@/components/curriculum';
import type { CatalogNode } from '@/lib/transport';

afterEach(cleanup);

describe('Curriculum', () => {
	it.each([false, true])('locates the current module with compact mode %s', (compact) => {
		const nodes: CatalogNode[] = [{
			title: 'A very long module title that wraps in the narrow sidebar without causing horizontal scroll',
			path: 'c/m1',
			role: 'module',
			files: [],
			looseFiles: [],
			children: [{
				title: 'Lesson 1',
				path: 'c/m1/l1',
				role: 'lesson',
				files: [{ name: 'one.mp4', path: 'c/m1/l1/one.mp4', size: 1, mediaId: 'm1', kind: 'media', availability: 'available' }],
				looseFiles: [],
				children: []
			}]
		}];
		render(
			<QueryClientProvider client={new QueryClient()}>
				<MemoryRouter>
					<Curriculum
						compact={compact}
						nodes={nodes}
						courseId="c"
						completed={new Set()}
						favorites={new Set()}
						activePath="c/m1/l1"
					/>
				</MemoryRouter>
			</QueryClientProvider>
		);
		if (compact) {
			const srOnly = screen.getByText('(current module)');
			expect(srOnly.parentElement?.className).toContain('relative');
			expect(srOnly.parentElement?.className).toContain('wrap-anywhere');
		} else {
			expect(screen.getByText('Current module').closest('summary')?.textContent).toContain(nodes[0].title);
		}
	});
});
