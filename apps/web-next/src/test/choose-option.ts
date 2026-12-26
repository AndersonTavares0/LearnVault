import { fireEvent, screen } from '@testing-library/react';

/** Picks an option of a `ui/select`, found by the accessible name of its trigger. */
export async function chooseOption(name: string | RegExp, option: string | RegExp) {
	fireEvent.keyDown(screen.getByRole('combobox', { name }), { key: 'ArrowDown' });
	const item = await screen.findByRole('option', { name: option });
	for (const type of ['pointerDown', 'mouseDown', 'pointerUp', 'mouseUp', 'click'] as const) fireEvent[type](item);
}
