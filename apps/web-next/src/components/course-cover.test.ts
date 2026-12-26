import { afterEach, expect, it, vi } from 'vitest';
import { readImage } from './course-cover';

afterEach(() => vi.restoreAllMocks());

/** A 32×32 frame: `ink` on the first pixels, `ground` everywhere else. */
function frame(ground: number, ink: number) {
	const data = new Uint8ClampedArray(32 * 32 * 4).map((_, i) => (i % 4 === 3 ? 255 : i < 400 ? ink : ground));
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => {}, getImageData: () => ({ data }) } as unknown as ReturnType<HTMLCanvasElement['getContext']>);
	return readImage(new Image());
}

it('dims only light pictures and drops nearly solid frames', () => {
	expect(frame(250, 20)).toEqual({ detailed: true, light: true });
	expect(frame(30, 230)).toEqual({ detailed: true, light: false });
	expect(frame(250, 248).detailed).toBe(false);
});
