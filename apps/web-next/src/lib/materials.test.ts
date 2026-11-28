import { describe, expect, it } from 'vitest';
import { filterMaterials, groupMaterials, isMinorMaterial, summarizeMaterials } from './materials';
import type { FileEntry } from './transport';

const file = (path: string): FileEntry => ({ path, name: path.split('/').pop()!, size: 1 });

describe('groupMaterials', () => {
	const files = [file('Calc/10 Series/notes.pdf'), file('Calc/2 Limits/b.pdf'), file('Calc/2 Limits/a10.pdf'), file('Calc/2 Limits/a2.pdf'), file('Calc/readme.txt')];
	it('groups by folder, drops the shared folders from the label and sorts naturally', () => {
		const groups = groupMaterials(files);
		expect(groups.map((group) => group.label)).toEqual(['', 'Limits', 'Series']);
		expect(groups[1].files.map((item) => item.name)).toEqual(['a2.pdf', 'a10.pdf', 'b.pdf']);
		expect(groups[2].key).toBe('Calc/10 Series');
	});
	it('keeps a single folder as one group with an empty label', () => {
		expect(groupMaterials([file('A/x.pdf'), file('A/y.pdf')]).map((group) => group.label)).toEqual(['']);
	});
});

describe('filterMaterials', () => {
	const files = [file('Física/Óptica/espelhos.pdf'), file('Física/Calor/Lista.pdf')];
	it('matches every word in the path, ignoring case and accents', () => {
		expect(filterMaterials(files, 'optica ESPELHOS').map((item) => item.name)).toEqual(['espelhos.pdf']);
		expect(filterMaterials(files, '  ')).toHaveLength(2);
		expect(filterMaterials(files, 'zzz')).toHaveLength(0);
	});
});

describe('repeated per-lesson files', () => {
	const files = [
		file('C/02 Loops/Descrição.html'), file('C/02 Loops/poster.jpg'), file('C/02 Loops/slides.pdf'), file('C/02 Loops/Site.url'),
		file('C/01 Intro/Descrição.html'), file('C/01 Intro/deck.apkg'), file('C/01 Intro/code.zip'), file('C/01 Intro/notes.md'), file('C/10 End/Descricao.html')
	];
	it('orders groups by curriculum and useful files first, with the folder as label', () => {
		const groups = groupMaterials(files);
		expect(groups.map((group) => group.label)).toEqual(['Intro', 'Loops', 'End']);
		expect(groups[0].files.map((item) => item.name)).toEqual(['code.zip', 'deck.apkg', 'notes.md', 'Descrição.html']);
		expect(groups[1].files.map((item) => item.name)).toEqual(['slides.pdf', 'Descrição.html', 'poster.jpg', 'Site.url']);
	});
	it('marks covers, shortcuts, subtitles and description pages as minor but keeps every file', () => {
		const withSubtitles = [...files, file('C/01 Intro/lesson.vtt'), file('C/01 Intro/lesson.srt'), file('C/01 Intro/lesson.ass'), file('C/01 Intro/lesson.ssa')];
		expect(withSubtitles.filter(isMinorMaterial).map((item) => item.name)).toEqual([
			'Descrição.html', 'poster.jpg', 'Site.url', 'Descrição.html', 'Descricao.html',
			'lesson.vtt', 'lesson.srt', 'lesson.ass', 'lesson.ssa'
		]);
		expect(groupMaterials(withSubtitles).flatMap((group) => group.files)).toHaveLength(withSubtitles.length);
	});
	it('summarizes the useful files by type', () => {
		expect(summarizeMaterials(files.filter((item) => !isMinorMaterial(item)))).toBe('1 PDF · 1 ZIP · 1 Anki deck · 1 note');
		expect(summarizeMaterials([file('a/x.pdf'), file('b/y.pdf')])).toBe('2 PDFs');
	});
});
