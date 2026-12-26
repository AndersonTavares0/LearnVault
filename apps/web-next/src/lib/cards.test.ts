import { describe, expect, it } from 'vitest';
import {
	aboutReviewTime,
	cardStage,
	cardsToClozeTsv,
	cardsToMarkdown,
	cardsToTsv,
	countMultiClozeNotes,
	dedupeCards,
	expandMultiClozeCards,
	extractClozeAnswers,
	hasCloze,
	insertCloze,
	isApkgFile,
	parseCards,
	parseCardsDetailed,
	parseCardsWithColumns,
	upcomingDueByDay
} from './cards';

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

	it('parses RFC-4180 multi-line quoted fields, escaped quotes, and custom separators', () => {
		const csv = [
			'#separator:comma',
			'#deck:Systems Engineering',
			'"Line 1\nLine 2","Answer ""quoted"", with comma"',
			'"#not-a-comment\ninside quotes","ok"'
		].join('\n');
		expect(parseCardsDetailed(csv)).toEqual({
			format: 'anki-tsv',
			deckName: 'Systems Engineering',
			skippedInvalid: 0,
			cards: [
				{ front: 'Line 1\nLine 2', back: 'Answer "quoted", with comma' },
				{ front: '#not-a-comment\ninside quotes', back: 'ok' }
			]
		});

		expect(parseCardsDetailed('#separator:pipe\nq1|a1\nq2|a2')).toMatchObject({
			format: 'anki-tsv',
			cards: [{ front: 'q1', back: 'a1' }, { front: 'q2', back: 'a2' }]
		});
		expect(parseCardsDetailed('#separator:space\nalpha beta')).toMatchObject({
			cards: [{ front: 'alpha', back: 'beta' }]
		});
		expect(parseCardsDetailed('q1,a1\ninvalid-line')).toEqual({
			format: 'delimited',
			deckName: null,
			skippedInvalid: 1,
			cards: [{ front: 'q1', back: 'a1' }]
		});
	});

	it('converts Anki HTML to LearnVault Markdown safely without raw HTML or double-decoding', () => {
		const tsv = [
			'#separator:tab',
			'#html:true',
			'"<b>Bold</b> <strong>Strong</strong> <i>Italic</i> <em>Em</em> <u>Under</u>"\t"Use <code>&lt;div&gt;</code> &amp; &quot;quotes&quot; &#39;s&#39;&nbsp;&apos;x&apos;"',
			'"<ul><li>one</li><li>two</li></ul>"\t"<pre><code class=""language-rs"">let a = 1 &lt; 2;<br>let b = 3;</code></pre>"',
			'"Line 1<div>Line 2</div><div><br></div><div>Line 3</div>"\t"<script>script text</script><p>First</p><p>Second</p><img src=not-loaded.png>"',
			'"&lt;b&gt;literal&lt;/b&gt; &amp;lt;b&amp;gt;"\t"plain"'
		].join('\n');

		expect(parseCards(tsv)).toEqual([
			{
				front: '**Bold** **Strong** *Italic* *Em* __Under__',
				back: 'Use `<div>` & "quotes" \'s\' \'x\''
			},
			{
				front: '- one\n- two',
				back: '```rs\nlet a = 1 < 2;\nlet b = 3;\n```'
			},
			{
				front: 'Line 1\nLine 2\n\nLine 3',
				back: 'First\n\nSecond'
			},
			{
				front: '<b>literal</b> &lt;b&gt;',
				back: 'plain'
			}
		]);
	});

	it('walks inert HTML nodes for nested formatting and ignores unsupported attributes', () => {
		const bodyBefore = document.body.innerHTML;
		const parsed = parseCardsDetailed('#html:true\n"<ol start=""4""><li><strong>First</strong> item</li><li>Second <em>item</em></li></ol>"\t"<p>Keep <span title=""two > one"">text</span>.</p>"');
		expect(parsed.cards).toEqual([{ front: '4. **First** item\n5. Second *item*', back: 'Keep text.' }]);
		expect(document.body.innerHTML).toBe(bodyBefore);
	});

	it('auto-detects HTML tags when #html header is omitted and respects #html:false', () => {
		expect(parseCards('<b>Question</b>\t<i>Answer</i>')).toEqual([
			{ front: '**Question**', back: '*Answer*' }
		]);
		expect(parseCards('#html:false\n<b>Literal</b>\t&lt;b&gt;')).toEqual([
			{ front: '<b>Literal</b>', back: '&lt;b&gt;' }
		]);
	});

	it('supports #tags column and #columns metadata headers', () => {
		const tsv = [
			'#separator:tab',
			'#columns:Tags\tFront\tBack',
			'#tags column:1',
			'"rust ownership"\t"What is Drop?"\t"Destructor trait"'
		].join('\n');
		expect(parseCardsDetailed(tsv).cards).toEqual([
			{ front: 'What is Drop?', back: 'Destructor trait', tags: ['rust', 'ownership'] }
		]);
	});

	it('parses 1-column and 2-column Anki Cloze notes cleanly', () => {
		const clozeFile = [
			'#separator:tab',
			'#notetype:Cloze',
			'#deck:Biology',
			'"The {{c1::mitochondria}} produces {{c2::ATP::energy}}."',
			'"{{c1::Osmosis}} moves water."\t"Across a semipermeable membrane"'
		].join('\n');

		expect(parseCardsDetailed(clozeFile)).toEqual({
			format: 'anki-cloze',
			deckName: 'Biology',
			skippedInvalid: 0,
			cards: [
				{
					front: 'The {{c1::mitochondria}} produces {{c2::ATP::energy}}.',
					back: 'mitochondria · ATP',
					cloze: true
				},
				{
					front: '{{c1::Osmosis}} moves water.',
					back: 'Across a semipermeable membrane',
					cloze: true
				}
			]
		});
	});

	it('exports Markdown formatting as Anki HTML with optional deckName, tags, and Cloze header', () => {
		const cards = [
			{
				front: 'What is **RAII** and `Drop`?',
				back: '*Resource* __cleanup__\n- step 1\n- step 2',
				tags: ['rust core', 'memory']
			}
		];
		const tsv = cardsToTsv(cards, { deckName: 'Rust\n101', includeTags: true });
		expect(tsv).toBe([
			'#separator:tab',
			'#html:true',
			'#deck:Rust 101',
			'#tags column:3',
			'"What is <b>RAII</b> and <code>Drop</code>?"\t"<i>Resource</i> <u>cleanup</u><ul><li>step 1</li><li>step 2</li></ul>"\t"rust_core memory"'
		].join('\n'));
		expect(parseCardsDetailed(tsv).cards).toEqual([
			{
				front: 'What is **RAII** and `Drop`?',
				back: '*Resource* __cleanup__\n- step 1\n- step 2',
				tags: ['rust_core', 'memory']
			}
		]);

		const clozeTsv = cardsToClozeTsv(
			[{ front: '{{c1::RAII}} ties lifetime to scope.', back: 'C++ and Rust idiom', tags: ['idioms'] }],
			{ deckName: 'Patterns', includeTags: true }
		);
		expect(clozeTsv.startsWith('#separator:tab\n#html:true\n#deck:Patterns\n#notetype:Cloze\n#tags column:3\n')).toBe(true);
		expect(parseCardsDetailed(clozeTsv)).toMatchObject({
			format: 'anki-cloze',
			deckName: 'Patterns',
			cards: [{ front: '{{c1::RAII}} ties lifetime to scope.', back: 'C++ and Rust idiom', cloze: true, tags: ['idioms'] }]
		});
		expect(cardsToTsv([{ front: '```rs\nlet x = 1;\n```', back: 'ok' }])).toContain('<code class=""language-rs"">');
		expect(cardsToTsv([{ front: '[Docs](https://example.com) [Sec](#sec) [Bad](javascript:alert(1))', back: '1. a\n\n2. b' }])).toContain(
			'"<a href=""https://example.com/"">Docs</a> Sec [Bad](javascript:alert(1))"\t"<ol><li>a</li></ol><ol start=""2""><li>b</li></ol>"'
		);
		expect(parseCards('#html:true\n"<a href=""https://example.com/"">Docs</a> and <a href=""javascript:alert(1)"">Bad</a>"\t"<ol start=""3""><li>third</li><li>fourth</li></ol>"')).toEqual([
			{ front: '[Docs](https://example.com/) and Bad', back: '3. third\n4. fourth' }
		]);
	});

	it('exports cards to structured Markdown', () => {
		const md = cardsToMarkdown(
			[
				{ deckName: 'Rust', lessonTitle: 'Ownership', front: 'What is ownership?', back: '```rs\nlet s = String::new();\n```' },
				{ deckName: 'Rust', lessonTitle: 'Ownership', front: 'Move semantics', back: 'Transfers ownership' }
			],
			'Study Deck'
		);
		expect(md).toContain('# Study Deck');
		expect(md).toContain('## Rust');
		expect(md).toContain('### Ownership');
		expect(md).toContain('```rs\nlet s = String::new();\n```');
		expect(md).toContain('---');
	});

	it('detects, extracts, and inserts Cloze deletions', () => {
		expect(hasCloze('plain text')).toBe(false);
		expect(hasCloze('{{c1::}}')).toBe(false);
		expect(hasCloze('Use {{c1::Drop}}')).toBe(true);
		expect(extractClozeAnswers('{{c1::a:b}} and {{c2::ATP::energy}}')).toEqual([
			{ index: 1, answer: 'a:b' },
			{ index: 2, answer: 'ATP', hint: 'energy' }
		]);

		expect(insertCloze('The mitochondria', 4, 16)).toEqual({
			value: 'The {{c1::mitochondria}}',
			start: 10,
			end: 22
		});
		expect(insertCloze('{{c1::A}} and {{c3::B}} and ', 28, 28)).toEqual({
			value: '{{c1::A}} and {{c3::B}} and {{c4::text}}',
			start: 34,
			end: 38
		});
	});

	it('deduplicates cards with normalized whitespace and classifies card stages', () => {
		const existing = [{ front: 'What is   RAII?', back: 'Resource\nAcquisition' }];
		const incoming = [
			{ front: '  What is RAII? ', back: 'Resource   Acquisition  ' },
			{ front: 'New card', back: 'Answer' },
			{ front: 'New   card', back: '  Answer ' }
		];
		expect(dedupeCards(incoming, existing)).toEqual({
			unique: [{ front: 'New card', back: 'Answer' }],
			duplicateCount: 2
		});

		const now = 1000;
		expect(cardStage({ intervalDays: 21, nextDue: 500 }, now)).toBe('mastered');
		expect(cardStage({ intervalDays: 0, nextDue: 1000 }, now)).toBe('new');
		expect(cardStage({ intervalDays: 3, nextDue: 900 }, now)).toBe('due');
		expect(cardStage({ intervalDays: 3, nextDue: 1200 }, now)).toBe('learning');
	});

	it('expands multi-cloze notes, parses Front :: Back, strips Anki sound tags, and detects .apkg files', () => {
		const parsed = parseCardsDetailed('#html:true\nStack {{c1::LIFO}} vs Heap {{c2::dynamic}} [sound:clip.mp3]\nPin&lt;P&gt; invariant :: Keeps a <code>!Unpin</code> target fixed.\n<b>&#x27;test&#x27;</b>\tOK');
		expect(parsed.cards).toEqual([
			{ front: 'Stack {{c1::LIFO}} vs Heap {{c2::dynamic}}', back: 'LIFO · dynamic', cloze: true },
			{ front: 'Pin<P> invariant', back: 'Keeps a `!Unpin` target fixed.' },
			{ front: "**'test'**", back: 'OK' }
		]);
		expect(countMultiClozeNotes(parsed.cards)).toBe(1);
		expect(expandMultiClozeCards(parsed.cards)).toEqual([
			{ front: 'Stack {{c1::LIFO}} vs Heap dynamic', back: 'LIFO', cloze: true },
			{ front: 'Stack LIFO vs Heap {{c2::dynamic}}', back: 'dynamic', cloze: true },
			{ front: 'Pin<P> invariant', back: 'Keeps a `!Unpin` target fixed.' },
			{ front: "**'test'**", back: 'OK' }
		]);
		expect(isApkgFile('deck.apkg')).toBe(true);
		expect(isApkgFile('deck.colpkg')).toBe(true);
		expect(isApkgFile('notes.txt', new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
		expect(isApkgFile('notes.txt', new Uint8Array([0x23, 0x73, 0x65, 0x70]))).toBe(false);
	});
});

describe('parseCardsWithColumns', () => {
	it('reports the columns and honours the ones the reader chose', () => {
		const text = '#separator:tab\nA1\tB1\tC1\nA2\tB2\tC2';
		const detected = parseCardsWithColumns(text);
		expect(detected).toMatchObject({ columnCount: 3, columns: { front: 0, back: 1 }, invalid: [] });
		expect(parseCardsWithColumns(text, { front: 2, back: 0 }).cards).toEqual([{ front: 'C1', back: 'A1' }, { front: 'C2', back: 'A2' }]);
	});

	it('lists the rows it leaves out and why', () => {
		const { invalid } = parseCardsWithColumns('#separator:tab\n\tback only\nfront only\t\nok\tfine');
		expect(invalid).toEqual([{ front: '', back: 'back only', reason: 'front' }, { front: 'front only', back: '', reason: 'back' }]);
	});
});

describe('aboutReviewTime', () => {
	it('rounds a long review to five minutes', () => {
		expect([1, 27, 180, 501].map(aboutReviewTime)).toEqual(['about 1 min', 'about 9 min', 'about 1 h', 'about 2 h 45 min']);
	});
});

describe('upcomingDueByDay', () => {
	it('buckets overdue and future due cards into 7 local days and skips suspended', () => {
		const noon = Math.floor(new Date(2026, 4, 10, 12, 0, 0).getTime() / 1000);
		const days = upcomingDueByDay([
			{ nextDue: noon - 86_400 },
			{ nextDue: noon + 60 },
			{ nextDue: noon + 86_400 },
			{ nextDue: noon + 3 * 86_400 },
			{ nextDue: noon + 10 * 86_400 },
			{ nextDue: noon, suspended: true }
		], noon, 'en');
		expect(days).toHaveLength(7);
		expect(days[0]).toMatchObject({ label: 'Today', count: 2, isToday: true });
		expect(days[1].count).toBe(1);
		expect(days[2].count).toBe(0);
		expect(days[3].count).toBe(1);
		expect(days.reduce((s, d) => s + d.count, 0)).toBe(4);
	});
});
