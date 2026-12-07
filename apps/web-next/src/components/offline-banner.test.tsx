import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OfflineBanner } from '@/components/offline-banner';
import { setLocale } from '@/lib/i18n';
import { progressOutbox } from '@/lib/progress-outbox';

afterEach(() => { cleanup(); vi.restoreAllMocks(); progressOutbox.set([]); setLocale('en', null); });

describe('offline banner', () => {
	it('appears when the browser goes offline and shows the queued positions', () => {
		const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
		render(<OfflineBanner />);
		expect(screen.queryByRole('region', { name: 'Connection' })).toBeNull();
		progressOutbox.set([{ mediaId: 'a', positionSeconds: 3, at: 1 }, { mediaId: 'b', positionSeconds: 4, at: 2 }]);
		online.mockReturnValue(false);
		act(() => { window.dispatchEvent(new Event('offline')); });
		const region = screen.getByRole('region', { name: 'Connection' });
		expect(region.textContent).toContain('No connection to the server');
		expect(region.textContent).toContain('2 queued');
		online.mockReturnValue(true);
		act(() => { window.dispatchEvent(new Event('online')); });
		expect(screen.queryByRole('region', { name: 'Connection' })).toBeNull();
	});
});
