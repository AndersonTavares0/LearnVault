import { describe, expect, it } from 'vitest';
import { dayKey, notesThisWeek, notesToMarkdown } from './notes-export';

describe('notes export', () => {
	it('writes a heading per course and lesson with the moment of each note', () => {
		const markdown = notesToMarkdown([
			{ course: 'Rust', lesson: 'Borrowing', positionSeconds: 192, updatedAt: 1, content: 'Owner drops\nat scope end' },
			{ course: 'Rust', lesson: 'Borrowing', positionSeconds: 48, updatedAt: 2, content: 'Readers or one writer' },
			{ course: 'Photo', lesson: 'Exposure', positionSeconds: 80, updatedAt: 3, content: 'ISO last' }
		]);
		expect(markdown).toBe('# LearnVault notes\n\n## Rust\n\n### Borrowing\n\n**0:48**\n\nReaders or one writer\n\n**3:12**\n\nOwner drops\nat scope end\n\n## Photo\n\n### Exposure\n\n**1:20**\n\nISO last\n');
	});

	it('keeps a note that starts with a code fence, a table or a list as that block', () => {
		const code = "```python\nprint('x')\n```";
		const table = '| a | b |\n| - | - |\n| 1 | 2 |';
		const markdown = notesToMarkdown([
			{ course: 'C', lesson: 'L', positionSeconds: 1, updatedAt: 1, content: code },
			{ course: 'C', lesson: 'L', positionSeconds: 2, updatedAt: 1, content: table },
			{ course: 'C', lesson: 'L', positionSeconds: 3, updatedAt: 1, content: '- one\n  - nested' }
		]);
		expect(markdown).toContain(`**0:01**\n\n${code}\n\n`);
		expect(markdown).toContain(`**0:02**\n\n${table}\n\n`);
		expect(markdown).toContain('**0:03**\n\n- one\n  - nested\n');
	});

	it('keys a note by the local day it was written', () => {
		expect(dayKey(new Date(2026, 10, 9, 23, 30).getTime() / 1000)).toBe('2026-11-09');
	});

	it('counts the notes written since Monday of the current week', () => {
		const wednesday = new Date(2026, 10, 11, 12);
		const at = (day: number) => new Date(2026, 10, day, 9).getTime() / 1000;
		expect(notesThisWeek([{ updatedAt: at(9) }, { updatedAt: at(11) }, { updatedAt: at(8) }], wednesday)).toBe(2);
	});
});
