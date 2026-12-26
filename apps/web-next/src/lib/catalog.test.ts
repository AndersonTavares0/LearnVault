import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from './i18n';
import { formatMinutes, collectMaterials, countCatalogFiles, countCatalogNode, countMissingVideos, courseProgress, formatCategoryName, formatCount, formatCourseCardMeta, formatCourseMeta, formatLessonCounts, formatLessonMeta, getCourseProgressStatus, isLessonMissing, lessonStudyMediaId } from './catalog';
import type { CatalogCounts } from './catalog';
import type { CatalogNode, FileEntry } from './transport';

function file(name: string, kind: string, availability = 'available'): FileEntry {
	return { name, path: name, size: 10, mediaId: name, kind, availability };
}

function missing(name: string, kind: string): FileEntry {
	return file(name, kind, 'missing');
}

describe('lessonStudyMediaId', () => {
	const first = file('first.webm', 'media');
	const second = file('second.webm', 'media');
	const missingFirst = { ...first, availability: ' MISSING ' };
	const missingSecond = { ...second, availability: 'missing' };

	it('follows the playable selection when a video is available', () => {
		expect(lessonStudyMediaId([first, second], second.mediaId)).toBe(second.mediaId);
		expect(lessonStudyMediaId([missingFirst, second], first.mediaId)).toBe(second.mediaId);
	});

	it('keeps the preferred catalog identity when all videos are missing', () => {
		expect(lessonStudyMediaId([missingFirst, missingSecond], second.mediaId)).toBe(second.mediaId);
	});

	it('falls back to the first catalogued ID when the preference is absent or stale', () => {
		const media = [{ ...missingFirst, mediaId: undefined }, missingSecond];
		expect(lessonStudyMediaId(media)).toBe(second.mediaId);
		expect(lessonStudyMediaId(media, 'stale-id')).toBe(second.mediaId);
	});

	it('returns null when there is no catalogued identity', () => {
		expect(lessonStudyMediaId([])).toBeNull();
		expect(lessonStudyMediaId([{ ...missingFirst, mediaId: undefined }])).toBeNull();
	});
});

function node(role: string, title: string, children: CatalogNode[] = [], files: FileEntry[] = []): CatalogNode {
	return { title, path: title, role, files, looseFiles: [], children };
}

/** Isolated lesson counts: the rest stays zeroed so as not to interfere with the format. */
function tally(lessons: number, missingLessons: number): CatalogCounts {
	return { modules: 0, lessons, missingLessons, videos: 0, materials: 0 };
}

const course = node('course', 'Rust', [
	node('module', 'Módulo 1', [
		node('lesson', 'Aula 1', [], [file('aula.mp4', 'media'), file('aula.srt', 'subtitle')]),
		node('lesson', 'Aula 2', [], [file('slide.pdf', 'material')])
	]),
	node('module', 'Módulo 2', [node('lesson', 'Aula 3', [], [file('aula-3.mp4', 'media'), file('aula-3.mp3', 'media')])]),
	node('lesson', 'Aula solta', [], [file('solto.bin', 'outro')])
]);

describe('countCatalogNode', () => {
	it('counts modules, lessons, videos and materials of the whole subtree', () => {
		expect(countCatalogNode(course)).toEqual({ modules: 2, lessons: 4, missingLessons: 0, videos: 3, materials: 2 });
	});

	it('counts the node itself when it is a lesson and ignores unknown kinds', () => {
		expect(countCatalogNode(node('lesson', 'Aula', [], [file('a.mp4', 'media'), file('x.bin', 'outro')]))).toEqual({ modules: 0, lessons: 1, missingLessons: 0, videos: 1, materials: 0 });
	});

	it('counts loose files of the node and of its children', () => {
		const category = node('category', 'TI', [node('lesson', 'Aula')], [file('nota.pdf', 'material')]);
		category.children[0].looseFiles = [file('extra.srt', 'subtitle')];
		expect(countCatalogNode(category)).toEqual({ modules: 0, lessons: 1, missingLessons: 0, videos: 0, materials: 2 });
	});

	it('counts a category inside a course as a module, as the curriculum shows it', () => {
		const course = node('course', 'Física', [node('category', 'A01 Cinemática', [node('lesson', 'Aula 1'), node('lesson', 'Aula 2')]), node('module', 'Extras', [node('lesson', 'Aula 3')])]);
		expect(countCatalogNode(course)).toMatchObject({ modules: 2, lessons: 3 });
	});

	it('returns zeros for an empty node', () => {
		expect(countCatalogNode(node('category', 'Vazia'))).toEqual({ modules: 0, lessons: 0, missingLessons: 0, videos: 0, materials: 0 });
	});
});

describe('countMissingVideos', () => {
	it('counts only media marked missing in the subtree', () => {
		const course = node('course', 'Curso', [
			node('module', 'Módulo', [
				node('lesson', 'Aula', [], [file('a.mp4', 'media'), missing('antiga.mp4', 'media')]),
				node('lesson', 'Sumida', [], [missing('b.mp4', 'media')])
			])
		]);
		expect(countMissingVideos(course)).toBe(2);
		expect(countMissingVideos(node('lesson', 'Íntegra', [], [file('c.mp4', 'media')]))).toBe(0);
	});
});

describe('countCatalogFiles', () => {
	it('counts only the files of the node itself', () => {
		const parent = node('lesson', 'Aula', [], [file('a.mp4', 'media')]);
		parent.children = [node('lesson', 'Bônus', [], [file('b.mp4', 'media'), file('b.pdf', 'material')])];
		expect(countCatalogFiles(parent)).toEqual({ videos: 1, audios: 0, materials: 0 });
		expect(countCatalogFiles(parent.children[0])).toEqual({ videos: 1, audios: 0, materials: 1 });
	});

	it('separates audio media from video media', () => {
		const audioLesson = node('lesson', 'Audio', [], [file('talk.wav', 'media'), file('notes.mp3', 'media'), file('slides.pdf', 'material')]);
		expect(countCatalogFiles(audioLesson)).toEqual({ videos: 0, audios: 2, materials: 1 });
	});
});

describe('isLessonMissing', () => {
	it('is false for a lesson whose media is available', () => {
		expect(isLessonMissing(node('lesson', 'Aula', [], [file('a.mp4', 'media')]))).toBe(false);
	});

	it('is true when every media file of the lesson is missing', () => {
		expect(isLessonMissing(node('lesson', 'Aula', [], [missing('a.mp4', 'media')]))).toBe(true);
		expect(isLessonMissing(node('lesson', 'Aula', [], [missing('a.mp4', 'media'), missing('b.mp4', 'media')]))).toBe(true);
	});

	it('is true for a mixed lesson whose media is missing and whose subtitle is available', () => {
		// Decision: only the media decides. The surviving subtitle does not make the lesson playable,
		// so the lesson stays missing — it is the media file that the row opens in the player.
		expect(isLessonMissing(node('lesson', 'Aula', [], [missing('a.mp4', 'media'), file('a.srt', 'subtitle')]))).toBe(true);
	});

	it('is false when at least one media file is still available', () => {
		expect(isLessonMissing(node('lesson', 'Aula', [], [missing('a.mp4', 'media'), file('b.mp4', 'media')]))).toBe(false);
	});

	it('is false for a lesson without any media file', () => {
		expect(isLessonMissing(node('lesson', 'Aula', [], [file('slide.pdf', 'material'), file('a.srt', 'subtitle')]))).toBe(false);
		expect(isLessonMissing(node('lesson', 'Aula'))).toBe(false);
	});

	it('reads availability tolerantly and looks at loose files too', () => {
		const lesson = node('lesson', 'Aula', [], [{ ...missing('a.mp4', 'media'), availability: ' MISSING ' }]);
		expect(isLessonMissing(lesson)).toBe(true);
		const loose = node('lesson', 'Aula');
		loose.looseFiles = [missing('a.mp4', 'media')];
		expect(isLessonMissing(loose)).toBe(true);
	});
});

describe('formatCount', () => {
	it('uses the singular for exactly one and the plural otherwise', () => {
		expect(formatCount(1, 'aula', 'aulas')).toBe('1 aula');
		expect(formatCount(2, 'aula', 'aulas')).toBe('2 aulas');
		expect(formatCount(0, 'material', 'materiais')).toBe('0 materiais');
	});
});

describe('formatLessonCounts', () => {
	beforeEach(() => setLocale('en'));
	afterEach(() => setLocale('en'));

	it('shows the available lessons and appends the missing ones when they exist', () => {
		expect(formatLessonCounts(tally(4, 0))).toBe('4 lessons');
		expect(formatLessonCounts(tally(4, 4))).toBe('4 lessons · 4 missing');
		expect(formatLessonCounts(tally(1, 3))).toBe('1 lesson · 3 missing');

		setLocale('pt-BR');
		expect(formatLessonCounts(tally(4, 0))).toBe('4 aulas');
		expect(formatLessonCounts(tally(4, 4))).toBe('4 aulas · 4 ausentes');
		expect(formatLessonCounts(tally(1, 3))).toBe('1 aula · 3 ausentes');
	});

	it('keeps the available count at zero instead of hiding a fully missing module', () => {
		expect(formatLessonCounts(tally(0, 4))).toBe('0 lessons · 4 missing');
		expect(formatLessonCounts(tally(0, 1))).toBe('0 lessons · 1 missing');
		expect(formatLessonCounts(tally(0, 0))).toBe('0 lessons');

		setLocale('pt-BR');
		expect(formatLessonCounts(tally(0, 4))).toBe('0 aulas · 4 ausentes');
		expect(formatLessonCounts(tally(0, 1))).toBe('0 aulas · 1 ausente');
		expect(formatLessonCounts(tally(0, 0))).toBe('0 aulas');
	});
});

describe('formatCourseMeta', () => {
	beforeEach(() => setLocale('en'));
	afterEach(() => setLocale('en'));

	it('joins every non-zero count in a stable order', () => {
		expect(formatCourseMeta({ modules: 3, lessons: 12, missingLessons: 0, videos: 20, materials: 4 })).toBe('3 modules · 12 lessons · 20 videos · 4 materials');

		setLocale('pt-BR');
		expect(formatCourseMeta({ modules: 3, lessons: 12, missingLessons: 0, videos: 20, materials: 4 })).toBe('3 módulos · 12 aulas · 20 vídeos · 4 materiais');
	});

	it('shows the video count only when lessons bundle more videos than there are lesson entries', () => {
		expect(formatCourseMeta({ modules: 0, lessons: 25, missingLessons: 0, videos: 25, materials: 0 })).not.toContain('video');
		expect(formatCourseMeta({ modules: 0, lessons: 12, missingLessons: 0, videos: 20, materials: 0 })).toBe('12 lessons · 20 videos');
	});

	it('omits zero parts and uses the singular for one', () => {
		expect(formatCourseMeta({ modules: 1, lessons: 1, missingLessons: 0, videos: 0, materials: 1 })).toBe('1 module · 1 lesson · 1 material');
		expect(formatCourseMeta({ modules: 0, lessons: 25, missingLessons: 0, videos: 25, materials: 180 })).toBe('25 lessons · 180 materials');

		setLocale('pt-BR');
		expect(formatCourseMeta({ modules: 1, lessons: 1, missingLessons: 0, videos: 0, materials: 1 })).toBe('1 módulo · 1 aula · 1 material');
		expect(formatCourseMeta({ modules: 0, lessons: 25, missingLessons: 0, videos: 25, materials: 180 })).toBe('25 aulas · 180 materiais');
	});

	it('reports available and missing lessons side by side', () => {
		expect(formatCourseMeta({ modules: 2, lessons: 4, missingLessons: 4, videos: 8, materials: 3 })).toBe('2 modules · 4 lessons · 4 missing · 3 materials');
		expect(formatCourseMeta({ modules: 1, lessons: 0, missingLessons: 3, videos: 3, materials: 0 })).toBe('1 module · 0 lessons · 3 missing');

		setLocale('pt-BR');
		expect(formatCourseMeta({ modules: 2, lessons: 4, missingLessons: 4, videos: 8, materials: 3 })).toBe('2 módulos · 4 aulas · 4 ausentes · 3 materiais');
		expect(formatCourseMeta({ modules: 1, lessons: 0, missingLessons: 3, videos: 3, materials: 0 })).toBe('1 módulo · 0 aulas · 3 ausentes');
	});

	it('returns an empty string when there is nothing to count', () => {
		expect(formatCourseMeta({ modules: 0, lessons: 0, missingLessons: 0, videos: 0, materials: 0 })).toBe('');
	});
});

describe('formatCourseCardMeta', () => {
	beforeEach(() => setLocale('en'));
	afterEach(() => setLocale('en'));

	it('keeps modules, lessons and a bundled video count for the card caption', () => {
		expect(formatCourseCardMeta({ modules: 3, lessons: 12, missingLessons: 0, videos: 20, materials: 4 })).toBe('3 modules · 12 lessons · 20 videos');
		expect(formatCourseCardMeta({ modules: 0, lessons: 25, missingLessons: 0, videos: 25, materials: 180 })).toBe('25 lessons');
		expect(formatCourseCardMeta({ modules: 2, lessons: 0, missingLessons: 0, videos: 0, materials: 9 })).toBe('2 modules');

		setLocale('pt-BR');
		expect(formatCourseCardMeta({ modules: 3, lessons: 12, missingLessons: 0, videos: 20, materials: 4 })).toBe('3 módulos · 12 aulas · 20 vídeos');
		expect(formatCourseCardMeta({ modules: 0, lessons: 25, missingLessons: 0, videos: 25, materials: 180 })).toBe('25 aulas');
		expect(formatCourseCardMeta({ modules: 2, lessons: 0, missingLessons: 0, videos: 0, materials: 9 })).toBe('2 módulos');
	});

	it('shows the missing lessons on the card instead of dropping them', () => {
		expect(formatCourseCardMeta({ modules: 2, lessons: 4, missingLessons: 4, videos: 0, materials: 0 })).toBe('2 modules · 4 lessons · 4 missing');
		expect(formatCourseCardMeta({ modules: 0, lessons: 0, missingLessons: 2, videos: 0, materials: 0 })).toBe('0 lessons · 2 missing');

		setLocale('pt-BR');
		expect(formatCourseCardMeta({ modules: 2, lessons: 4, missingLessons: 4, videos: 0, materials: 0 })).toBe('2 módulos · 4 aulas · 4 ausentes');
		expect(formatCourseCardMeta({ modules: 0, lessons: 0, missingLessons: 2, videos: 0, materials: 0 })).toBe('0 aulas · 2 ausentes');
	});

	it('returns an empty string for a course without structure yet', () => {
		expect(formatCourseCardMeta({ modules: 0, lessons: 0, missingLessons: 0, videos: 0, materials: 0 })).toBe('');
	});
});

describe('formatLessonMeta', () => {
	beforeEach(() => setLocale('en'));
	afterEach(() => setLocale('en'));

	it('shows videos and materials with correct plurals', () => {
		expect(formatLessonMeta({ videos: 2, materials: 3 })).toBe('2 videos · 3 materials');
		expect(formatLessonMeta({ videos: 1, materials: 1 })).toBe('1 video · 1 material');

		setLocale('pt-BR');
		expect(formatLessonMeta({ videos: 2, materials: 3 })).toBe('2 vídeos · 3 materiais');
		expect(formatLessonMeta({ videos: 1, materials: 1 })).toBe('1 vídeo · 1 material');
	});

	it('omits zero parts and returns an empty string when silent', () => {
		expect(formatLessonMeta({ videos: 0, materials: 5 })).toBe('5 materials');
		expect(formatLessonMeta({ videos: 4, materials: 0 })).toBe('4 videos');
		expect(formatLessonMeta({ videos: 0, materials: 0 })).toBe('');

		setLocale('pt-BR');
		expect(formatLessonMeta({ videos: 0, materials: 5 })).toBe('5 materiais');
		expect(formatLessonMeta({ videos: 4, materials: 0 })).toBe('4 vídeos');
		expect(formatLessonMeta({ videos: 0, materials: 0 })).toBe('');
	});

	it('formats audio counts with singular and plural in English and Portuguese', () => {
		expect(formatLessonMeta({ videos: 0, audios: 1, materials: 0 })).toBe('1 audio');
		expect(formatLessonMeta({ videos: 0, audios: 2, materials: 1 })).toBe('2 audios · 1 material');

		setLocale('pt-BR');
		expect(formatLessonMeta({ videos: 0, audios: 1, materials: 0 })).toBe('1 áudio');
		expect(formatLessonMeta({ videos: 0, audios: 2, materials: 1 })).toBe('2 áudios · 1 material');
	});
});

describe('collectMaterials', () => {
	it('collects non-media files from the whole course without duplicating paths', () => {
		const lesson = node('lesson', 'Aula', [], [file('aula.mp4', 'media'), file('aula.pdf', 'material'), file('aula.srt', 'subtitle')]);
		const module = node('module', 'Módulo', [lesson], [file('modulo.pdf', 'material')]);
		const course = node('course', 'Curso', [module], [file('aula.pdf', 'material'), file('extra.zip', 'outro')]);
		expect(collectMaterials(course).map((entry) => entry.path)).toEqual(['aula.pdf', 'extra.zip', 'modulo.pdf', 'aula.srt']);
	});

	it('returns an empty list when the course has no supporting files', () => {
		expect(collectMaterials(node('course', 'Curso', [node('lesson', 'Aula', [], [file('aula.mp4', 'media')])]))).toEqual([]);
	});
});

describe('lesson counting with missing media', () => {
	beforeEach(() => setLocale('pt-BR'));
	afterEach(() => setLocale('en'));
	const mixedModule = node('module', 'Módulo 1', [
		node('lesson', 'Aula 1', [], [file('aula-1.mp4', 'media')]),
		node('lesson', 'Aula 2', [], [file('aula-2.mp4', 'media')]),
		node('lesson', 'Aula 3', [], [file('aula-3.mp4', 'media')]),
		node('lesson', 'Aula 4', [], [file('aula-4.mp4', 'media')]),
		node('lesson', 'Aula 5', [], [missing('aula-5.mp4', 'media')]),
		node('lesson', 'Aula 6', [], [missing('aula-6.mp4', 'media'), file('aula-6.srt', 'subtitle')]),
		node('lesson', 'Aula 7', [], [missing('aula-7.mp4', 'media')]),
		node('lesson', 'Aula 8', [], [missing('aula-8.mp4', 'media')])
	]);

	it('splits available and missing lessons instead of dropping the missing ones', () => {
		expect(countCatalogNode(mixedModule)).toMatchObject({ modules: 1, lessons: 4, missingLessons: 4 });
		expect(formatLessonCounts(countCatalogNode(mixedModule))).toBe('4 aulas · 4 ausentes');
	});

	it('counts a lesson without media as an available lesson', () => {
		const module = node('module', 'Módulo', [node('lesson', 'Só material', [], [file('slide.pdf', 'material')])]);
		expect(countCatalogNode(module)).toMatchObject({ lessons: 1, missingLessons: 0 });
	});

	it('keeps the meta readable when every lesson is missing', () => {
		const onlyMissing = node('course', 'Curso', [node('module', 'Módulo', [node('lesson', 'Aula', [], [missing('aula.mp4', 'media')])])], [file('aviso.pdf', 'material')]);
		const counts = countCatalogNode(onlyMissing);
		// The file sums keep describing what is catalogued; the missing lesson
		// shows up in the lessons part itself, without vanishing from the meta nor becoming an empty label.
		expect(counts).toEqual({ modules: 1, lessons: 0, missingLessons: 1, videos: 1, materials: 1 });
		expect(formatCourseMeta(counts)).toBe('1 módulo · 0 aulas · 1 ausente · 1 material');
		expect(formatCourseCardMeta(counts)).toBe('1 módulo · 0 aulas · 1 ausente');
	});

	it('restores the lesson when a later index reports the media as available again', () => {
		const media = missing('aula.mp4', 'media');
		const catalog = node('course', 'Curso', [node('module', 'Módulo', [node('lesson', 'Aula', [], [media])])]);
		expect(countCatalogNode(catalog)).toMatchObject({ lessons: 0, missingLessons: 1 });
		expect(formatLessonCounts(countCatalogNode(catalog))).toBe('0 aulas · 1 ausente');
		// The reindex rewrites `availability = 'available'` when the file returns to the disk
		// (crates/core/src/rescan.rs). The client derives everything from the payload it receives: the lesson
		// goes back to being counted as available and the badge disappears on its own.
		media.availability = 'available';
		expect(isLessonMissing(catalog.children[0].children[0])).toBe(false);
		expect(countCatalogNode(catalog)).toMatchObject({ lessons: 1, missingLessons: 0 });
		expect(formatLessonCounts(countCatalogNode(catalog))).toBe('1 aula');
	});
});

describe('getCourseProgressStatus', () => {
	it('classifies courses as not_started, in_progress, or completed accurately', () => {
		const testCourse = node('course', 'Test', [
			node('lesson', 'L1', [], [file('l1.mp4', 'media')]),
			node('lesson', 'L2', [], [file('l2.mp4', 'media')]),
		]);

		// None completed or in progress
		expect(getCourseProgressStatus(testCourse, new Set())).toBe('not_started');

		// 1 completed, 1 pending -> in_progress
		expect(getCourseProgressStatus(testCourse, new Set(['l1.mp4']))).toBe('in_progress');

		// None completed, but 1 in progress with watched time -> in_progress
		expect(getCourseProgressStatus(testCourse, new Set(), new Set(['l1.mp4']))).toBe('in_progress');

		// All completed -> completed
		expect(getCourseProgressStatus(testCourse, new Set(['l1.mp4', 'l2.mp4']))).toBe('completed');
	});

	it('allows completion when course contains non-media material lessons', () => {
		const mixedCourse = node('course', 'Mixed', [
			node('lesson', 'Video Lesson', [], [file('v1.mp4', 'media')]),
			node('lesson', 'Reading Lesson', [], [file('slides.pdf', 'material')]),
		]);

		expect(getCourseProgressStatus(mixedCourse, new Set())).toBe('not_started');
		expect(getCourseProgressStatus(mixedCourse, new Set(['v1.mp4']))).toBe('completed');
	});
});

describe('formatCategoryName', () => {
	// The cases of `title_tests` in crates/core/src/catalog.rs: both sides must clean a name the same way.
	it.each([
		['01 Intro', 'Intro'], ['1.2 - X', 'X'], ['01.Intro', 'Intro'], ['01_Intro', 'Intro'], ['1-intro', 'intro'], ['1-Introdução ao curso', 'Introdução ao curso'],
		['3 Vetores', 'Vetores'], ['01 intro', 'intro'], ['01Intro', 'Intro'], ['100 - Intro', 'Intro'], ['01 - 02 - Intro', 'Intro'], ['01-02 Intro', 'Intro'], ['- 1. Intro', 'Intro'],
		['4. ｜Gere o seu Guia', 'Gere o seu Guia'], ['02 — Introdução', 'Introdução'], ['01.3D Modelling', '3D Modelling'], ['01 - 7 Habits', '7 Habits'], ['01-100 Days', '100 Days']
	])('drops the ordering prefix of "%s"', (name, title) => expect(formatCategoryName(name)).toBe(title));

	it.each(['3D Modelling', '2FA', '7zip', '1º Ano', '100% Python', '100 Days of Code', '365 dias', '1984 George Orwell', '2024 - ENEM', '2024.1 - Cálculo', '2024-01-15 Aula', '7 dicas de estudo', '3-phase motors', '3.5mm audio'])('keeps the number of "%s"', (name) => {
		for (const prefix of ['', '01 - ', '1. ']) expect(formatCategoryName(prefix + name)).toBe(name);
	});

	it('strips leading numeric prefixes and separators', () => {
		expect(formatCategoryName('01 - Programacao e Desenvolvimento')).toBe('Programacao e Desenvolvimento');
		expect(formatCategoryName('02. Design de Interfaces')).toBe('Design de Interfaces');
		expect(formatCategoryName('3_ DevOps e Cloud')).toBe('DevOps e Cloud');
		expect(formatCategoryName('10 - Machine Learning')).toBe('Machine Learning');
	});

	it('preserves names without numeric prefixes', () => {
		expect(formatCategoryName('Desenvolvimento Web')).toBe('Desenvolvimento Web');
		expect(formatCategoryName('Geral')).toBe('Geral');
	});

	it('handles numeric-only or empty strings gracefully', () => {
		expect(formatCategoryName('01')).toBe('01');
		expect(formatCategoryName('')).toBe('');
	});
});


describe('courseProgress', () => {
	it('counts playable lessons once and ignores missing or media-less lessons', () => {
		const progressCourse = node('course', 'P', [
			node('module', 'M', [
				node('lesson', 'Two videos', [], [file('a.mp4', 'media'), file('b.mp4', 'media')]),
				node('lesson', 'Slides', [], [file('s.pdf', 'material')]),
				node('lesson', 'Gone', [], [missing('g.mp4', 'media')])
			]),
			node('lesson', 'Last', [], [file('c.mp4', 'media')])
		]);
		expect(courseProgress(progressCourse, new Set())).toEqual({ done: 0, total: 2 });
		expect(courseProgress(progressCourse, new Set(['b.mp4']))).toEqual({ done: 1, total: 2 });
		expect(courseProgress(progressCourse, new Set(['b.mp4', 'c.mp4', 'g.mp4']))).toEqual({ done: 2, total: 2 });
	});
});

describe('formatMinutes', () => {
	it('reads as hours from an hour on', () => {
		expect([0, 35, 60, 65, 167].map(formatMinutes)).toEqual(['0 min', '35 min', '1 h', '1 h 5 min', '2 h 47 min']);
	});
});
