import { describe, expect, it } from 'vitest';
import { highlightParts, matchActions, parseCues, searchCues } from './palette';

describe('palette helpers', () => {
	it('parses VTT and SRT cues with their start seconds', () => {
		const vtt = 'WEBVTT\n\n00:01:05.500 --> 00:01:08.000\nO <b>borrow</b> checker\n\n02:00.000 --> 02:03.000\nOutra fala';
		expect(parseCues(vtt)).toEqual([{ start: 65, text: 'O borrow checker' }, { start: 120, text: 'Outra fala' }]);
		expect(parseCues('1\n00:00:10,000 --> 00:00:12,000\nolá mundo\n')).toEqual([{ start: 10, text: 'olá mundo' }]);
	});

	it('strips nested, VTT-typed, and unclosed angle-bracket tags completely', () => {
		const nested = '00:00:01.000 --> 00:00:02.000\n<scr<script>ipt>Hello</script> <c.cyan><00:00:01.500>world</c>\n\n00:00:03.000 --> 00:00:04.000\nSafe <script';
		expect(parseCues(nested)).toEqual([
			{ start: 1, text: 'Hello world' },
			{ start: 3, text: 'Safe' }
		]);
	});

	it('finds cues ignoring accents and case, and caps the hits', () => {
		const cues = [{ start: 1, text: 'Referências mutáveis' }, { start: 2, text: 'nada' }, { start: 3, text: 'referencias de novo' }];
		expect(searchCues(cues, 'REFERENCIAS').map((cue) => cue.start)).toEqual([1, 3]);
		expect(searchCues(cues, 'referencias', 1)).toHaveLength(1);
		expect(searchCues(cues, '  ')).toEqual([]);
	});

	it('matches actions by label or keywords, and `>` shows them all', () => {
		const actions = [{ id: 'review', label: 'Go to Review', keywords: 'revisão cartões' }, { id: 'theme', label: 'Toggle theme', keywords: 'tema escuro' }];
		expect(matchActions(actions, 'revisao').actions.map((a) => a.id)).toEqual(['review']);
		expect(matchActions(actions, '>').actions).toHaveLength(2);
		expect(matchActions(actions, '> tema')).toMatchObject({ only: true, actions: [{ id: 'theme' }] });
		expect(matchActions(actions, 'zzz').actions).toEqual([]);
	});

	it('marks every query word in a title, case blind, and escapes regex characters', () => {
		expect(highlightParts('Borrow checker: borrow rules', 'borrow')).toEqual([{ text: 'Borrow', marked: true }, { text: ' checker: ', marked: false }, { text: 'borrow', marked: true }, { text: ' rules', marked: false }]);
		expect(highlightParts('a+b (c)', 'a+b (c')).toEqual([{ text: 'a+b', marked: true }, { text: ' ', marked: false }, { text: '(c', marked: true }, { text: ')', marked: false }]);
		expect(highlightParts('plain', '> ')).toEqual([{ text: 'plain', marked: false }]);
	});
});
