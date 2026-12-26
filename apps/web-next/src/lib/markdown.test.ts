import { describe, expect, it } from 'vitest';
import { applyFormat, parseDocumentMarkdown, parseMarkdown, plainTextMarkdown, safeHref } from './markdown';

describe('markdown', () => {
	it('reads headings, lists, paragraphs and inline marks', () => {
		expect(parseMarkdown('## Title\nsome **bold** and *slanted* and __under__\n\n- one\n- two\n1. first')).toEqual([
			{ kind: 'heading', level: 2, inlines: [{ text: 'Title' }] },
			{ kind: 'paragraph', lines: [[{ text: 'some ' }, { text: 'bold', bold: true }, { text: ' and ' }, { text: 'slanted', italic: true }, { text: ' and ' }, { text: 'under', underline: true }]] },
			{ kind: 'list', ordered: false, items: [[{ text: 'one' }], [{ text: 'two' }]] },
			{ kind: 'list', ordered: true, items: [[{ text: 'first' }]] }
		]);
	});

	it('keeps markup-looking text as plain text, never as HTML', () => {
		expect(parseMarkdown('<img src=x onerror=alert(1)>')).toEqual([{ kind: 'paragraph', lines: [[{ text: '<img src=x onerror=alert(1)>' }]] }]);
	});

	it('wraps the selection, or a placeholder, in marks', () => {
		expect(applyFormat('say hello now', 4, 9, 'bold')).toEqual({ value: 'say **hello** now', start: 6, end: 11 });
		expect(applyFormat('', 0, 0, 'italic')).toEqual({ value: '*text*', start: 1, end: 5 });
	});

	it('turns whole lines into a heading or a list, and back', () => {
		expect(applyFormat('a\nb', 0, 3, 'bullets').value).toBe('- a\n- b');
		expect(applyFormat('- a\n- b', 0, 7, 'numbered').value).toBe('1. a\n2. b');
		expect(applyFormat('plain', 0, 0, 'h2').value).toBe('## plain');
	});

	it('keeps a selection that ends at the start of a line to the lines it covers', () => {
		expect(applyFormat('one\ntwo\nthree', 0, 4, 'bullets').value).toBe('- one\ntwo\nthree');
	});

	it('treats a cursor at the very start of text that begins with a line break as that empty line', () => {
		expect(applyFormat('\nabc', 0, 0, 'bullets').value).toBe('- \nabc');
	});

	it('leaves double underscores inside a word alone', () => {
		expect(parseMarkdown('call __init__ now')).toEqual([{ kind: 'paragraph', lines: [[{ text: 'call ' }, { text: 'init', underline: true }, { text: ' now' }]] }]);
		expect(parseMarkdown('snake__case__name')).toEqual([{ kind: 'paragraph', lines: [[{ text: 'snake__case__name' }]] }]);
	});

	it('parses inline code spans and keeps inner markers literal', () => {
		expect(parseMarkdown('Run `docker image prune` or `a * b`')).toEqual([
			{ kind: 'paragraph', lines: [[{ text: 'Run ' }, { text: 'docker image prune', code: true }, { text: ' or ' }, { text: 'a * b', code: true }]] }
		]);
	});

	it('strips block and inline markers for compact plain-text previews', () => {
		expect(plainTextMarkdown('## Summary\nRun **important** `docker image prune`\n- first\n- second')).toBe('Summary Run important docker image prune first · second');
	});

	it('parses fenced code blocks cleanly without interpreting inner markers', () => {
		expect(parseMarkdown('```rs\nlet x = **not bold**;\n```')).toEqual([
			{ kind: 'code', language: 'rs', code: 'let x = **not bold**;' }
		]);
		expect(applyFormat('a\nb', 0, 3, 'code').value).toBe('```\na\nb\n```');
	});

	it('allows only http, https, mailto and same-page links', () => {
		expect(safeHref('https://example.com/a')).toBe('https://example.com/a');
		expect(safeHref('http://localhost:8090')).toBe('http://localhost:8090/');
		expect(safeHref('mailto:learner@example.com')).toBe('mailto:learner@example.com');
		expect(safeHref('#section-1')).toBe('#section-1');
		expect(safeHref('javascript:alert(1)')).toBeNull();
		expect(safeHref('data:text/html,<script>alert(1)</script>')).toBeNull();
		expect(safeHref('file:///etc/passwd')).toBeNull();
		expect(safeHref('/relative/path')).toBeNull();
	});

	it('parses h1, h4, quotes, rules, nested lists, task lists, tables, links and image placeholders', () => {
		const doc = parseDocumentMarkdown([
			'# Chapter',
			'#### Detail',
			'> Quoted line',
			'---',
			'- [x] Done',
			'- [ ] Todo',
			'  - Nested child',
			'| Name | Value |',
			'| --- | --- |',
			'| Alpha | 1 |',
			'See [Docs](https://example.com) and [Bad](javascript:alert(1)) and ![Diagram](diagram.png)'
		].join('\n'));

		expect(doc[0]).toEqual({ kind: 'heading', level: 1, inlines: [{ text: 'Chapter' }] });
		expect(doc[1]).toEqual({ kind: 'heading', level: 4, inlines: [{ text: 'Detail' }] });
		expect(doc[2]).toEqual({ kind: 'quote', lines: [[{ text: 'Quoted line' }]] });
		expect(doc[3]).toEqual({ kind: 'rule' });
		expect(doc[4]).toEqual({
			kind: 'list',
			ordered: false,
			items: [
				{ inlines: [{ text: 'Done' }], checked: true },
				{
					inlines: [{ text: 'Todo' }],
					checked: false,
					children: [{ kind: 'list', ordered: false, items: [{ inlines: [{ text: 'Nested child' }] }] }]
				}
			]
		});
		expect(doc[5]).toEqual({
			kind: 'table',
			headers: [[{ text: 'Name' }], [{ text: 'Value' }]],
			rows: [[[{ text: 'Alpha' }], [{ text: '1' }]]]
		});
		expect(doc[6]).toEqual({
			kind: 'paragraph',
			lines: [[
				{ text: 'See ' },
				{ text: 'Docs', href: 'https://example.com/' },
				{ text: ' and ' },
				{ text: '[Bad](javascript:alert(1))' },
				{ text: ' and ' },
				{ text: 'Diagram', image: true }
			]]
		});
	});

	it('parses links with optional titles and keeps blocked schemes as literal source text', () => {
		const doc = parseDocumentMarkdown('Read [MDN](https://developer.mozilla.org/en-US/docs/Web "MDN docs"), [Next](02-setup.md), [Introdução](#introdução), [J](javascript:alert(1)), [D](data:text/html,hi), [F](file:///etc/passwd) and ![Alt](pic.png "Cap").');
		expect(doc[0]).toEqual({
			kind: 'paragraph',
			lines: [[
				{ text: 'Read ' },
				{ text: 'MDN', href: 'https://developer.mozilla.org/en-US/docs/Web' },
				{ text: ', ' },
				{ text: 'Next' },
				{ text: ', ' },
				{ text: 'Introdução' },
				{ text: ', ' },
				{ text: '[J](javascript:alert(1))' },
				{ text: ', ' },
				{ text: '[D](data:text/html,hi)' },
				{ text: ', ' },
				{ text: '[F](file:///etc/passwd)' },
				{ text: ' and ' },
				{ text: 'Alt', image: true },
				{ text: '.' }
			]]
		});
	});

	it('parses long malformed inline inputs in linear time for every inline construct', () => {
		const long = 8000;
		const cases = [
			`[MDN](https://developer.mozilla.org/en-US/docs/Web/${'a'.repeat(60)} "MDN")`,
			`[unclosed](https://example.com/${'a'.repeat(long)}`,
			`[a](https://`.repeat(1500),
			`${'[a]('.repeat(2500)})`,
			`a | b\n${' '.repeat(long)}---`,
			`![unclosed](https://example.com/${'a'.repeat(long)}`,
			`![a](https://`.repeat(1500),
			`${'['.repeat(long)}](${'a'.repeat(long)}`,
			`\`${'a'.repeat(long)}`,
			`${'`a'.repeat(2000)}`,
			`**${'a'.repeat(long)}`,
			`${'**a*'.repeat(2000)}`,
			`__${'a'.repeat(long)}`,
			`${'__a_'.repeat(2000)}`,
			`*${'a'.repeat(long)}`,
			`${'* '.repeat(2000)}`
		];
		const start = performance.now();
		for (const input of cases) parseDocumentMarkdown(input);
		expect(performance.now() - start).toBeLessThan(250);
	});

	it('keeps ordered list start numbers across blank lines and code blocks', () => {
		const doc = parseDocumentMarkdown('1. first\n\n2. second\n\n```sh\necho hi\n```\n\n3. third');
		expect(doc).toEqual([
			{ kind: 'list', ordered: true, items: [[{ text: 'first' }]].map((inlines) => ({ inlines })) },
			{ kind: 'list', ordered: true, start: 2, items: [{ inlines: [{ text: 'second' }] }] },
			{ kind: 'code', language: 'sh', code: 'echo hi' },
			{ kind: 'list', ordered: true, start: 3, items: [{ inlines: [{ text: 'third' }] }] }
		]);
		expect(parseMarkdown('1. first\n\n2. second')).toEqual([
			{ kind: 'list', ordered: true, items: [[{ text: 'first' }]] },
			{ kind: 'list', ordered: true, start: 2, items: [[{ text: 'second' }]] }
		]);
	});

	it('keeps multiple nested child lists instead of dropping earlier ones', () => {
		const doc = parseDocumentMarkdown('- a\n    - b\n  1. c\n  1. d');
		expect(doc).toEqual([
			{
				kind: 'list',
				ordered: false,
				items: [{
					inlines: [{ text: 'a' }],
					children: [
						{ kind: 'list', ordered: false, items: [{ inlines: [{ text: 'b' }] }] },
						{ kind: 'list', ordered: true, items: [{ inlines: [{ text: 'c' }] }, { inlines: [{ text: 'd' }] }] }
					]
				}]
			}
		]);
		expect(plainTextMarkdown('- a\n    - b\n  1. c')).toBe('a · b · c');
	});
});
