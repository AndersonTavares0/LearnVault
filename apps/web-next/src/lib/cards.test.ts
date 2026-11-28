import { describe, expect, it } from 'vitest';
import { cardsToTsv, parseCards } from './cards';

describe('card exchange', () => {
	it('writes Anki headers and one quoted HTML field pair per card, keeping line breaks', () => {
		expect(cardsToTsv([{ front: 'What is\na lifetime?', back: 'A\tname' }, { front: '"quoted" <b> & co', back: 'a' }])).toBe(
			['#separator:tab', '#html:true', '#deck:LearnVault', '"What is<br>a lifetime?"\t"A name"', '"""quoted"" &lt;b&gt; &amp; co"\t"a"'].join('\n')
		);
	});

	it('reads its own export back exactly, including quotes, markup and line breaks', () => {
		const cards = [{ front: '"docker run -it"?', back: 'Line one\nline two <b>not bold</b> & more' }];
		expect(parseCards(cardsToTsv(cards))).toEqual(cards);
	});

	it('reads what it writes', () => {
		const cards = [{ front: 'Many readers', back: 'or one writer' }, { front: 'q', back: 'a, b; c' }];
		expect(parseCards(cardsToTsv(cards))).toEqual(cards);
	});

	it('accepts semicolon or comma files and skips comments, blanks and one-sided lines', () => {
		expect(parseCards('#separator:tab\n\nfront;back\nq,a\nonly-front\n;no-front\n')).toEqual([{ front: 'front', back: 'back' }, { front: 'q', back: 'a' }]);
	});
});
