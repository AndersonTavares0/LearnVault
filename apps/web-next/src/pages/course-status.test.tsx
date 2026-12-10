import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Catalog, FileEntry, StudyProgress } from '@/lib/transport';
import { setLocale } from '@/lib/i18n';
import { renderApp } from '@/test/render-app';

const media = (id: string): FileEntry => ({ name: `${id}.mp4`, path: `c/${id}.mp4`, size: 1, mediaId: id, kind: 'media', availability: 'available' });
const lesson = (title: string, id: string) => ({ title, path: `c/${title}`, role: 'lesson' as const, files: [media(id)], looseFiles: [], children: [] });
const progress = (mediaId: string): StudyProgress => ({ mediaId, positionSeconds: 0, completed: true, updatedAt: 1, recorded: true });

afterEach(() => { cleanup(); setLocale('en', null); });

describe('course page status', () => {
	it('explains a low-confidence structure in plain words, one line per concern', () => {
		const catalog: Catalog = { complete: true, looseFiles: [], nodes: [{
			title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [], children: [lesson('Intro', 'one')],
			structure: { confidence: 'low', concerns: ['no_lessons', 'loose_materials'] },
		}] };
		renderApp('/course/c', { catalog });
		expect(screen.getByRole('note')).toBeTruthy();
		expect(screen.getByText('Check your course files')).toBeTruthy();
		expect(screen.getByText('No lesson has a video, so the lesson list may be empty.')).toBeTruthy();
		// A material beside the course is not a problem worth a line.
		expect(screen.queryByText('Some materials are not attached to a lesson.')).toBeNull();
	});

	it('does not infer an alphabetical order from numbering or loose files', () => {
		const catalog: Catalog = { complete: true, looseFiles: [], nodes: [{
			title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [], children: [lesson('Intro', 'one')],
			structure: { confidence: 'medium', concerns: ['loose_materials', 'lessons_without_numbering'] },
		}] };
		renderApp('/course/c', { catalog });
		expect(screen.queryByRole('note')).toBeNull();
	});

	it('shows no note when the structure is clear', () => {
		const catalog: Catalog = { complete: true, looseFiles: [], nodes: [{
			title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [], children: [lesson('Intro', 'one')],
			structure: { confidence: 'high', concerns: [] },
		}] };
		renderApp('/course/c', { catalog });
		expect(screen.queryByRole('note')).toBeNull();
	});

	it('shows a pending state instead of empty-course claims before the first scan', () => {
		const catalog: Catalog = { complete: true, looseFiles: [], nodes: [{
			title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [], children: [],
			scanStatus: 'not_started', structure: { confidence: 'low', concerns: ['no_lessons'] },
		}] };
		renderApp('/course/c', { catalog });
		expect(screen.getByText('This course has not been indexed yet.')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'View indexing in Library' }).getAttribute('href')).toBe('/library');
		expect(screen.queryByText('No lessons available')).toBeNull();
		expect(screen.queryByText('No lessons found in this course yet.')).toBeNull();
		expect(screen.queryByText('No lesson has a video, so the lesson list may be empty.')).toBeNull();
	});

	it('shows localized recovery after an incomplete scan without hiding existing lessons', () => {
		setLocale('pt-BR', null);
		const catalog: Catalog = { complete: false, looseFiles: [], nodes: [{
			title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [], children: [lesson('Intro', 'one')],
			scanStatus: 'incomplete', structure: { confidence: 'low', concerns: ['no_lessons'] },
		}] };
		renderApp('/course/c', { catalog });
		expect(screen.getByText('A última indexação não conseguiu verificar este curso. As aulas já indexadas continuam disponíveis.')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Ver indexação na Biblioteca' }).getAttribute('href')).toBe('/library');
		expect(screen.getAllByText('Intro').length).toBeGreaterThan(0);
		expect(screen.queryByText('Ainda não encontramos aulas neste curso.')).toBeNull();
	});

	it('announces completion once every lesson is done', () => {
		const catalog: Catalog = { complete: true, looseFiles: [], nodes: [{
			title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [], children: [lesson('Intro', 'one'), lesson('Next', 'two')],
		}] };
		renderApp('/course/c', { catalog, recent: [progress('one'), progress('two')] });
		expect(screen.getByText('Course complete. Well done.')).toBeTruthy();
	});

	it('does not announce completion while a lesson is still open', () => {
		const catalog: Catalog = { complete: true, looseFiles: [], nodes: [{
			title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [], children: [lesson('Intro', 'one'), lesson('Next', 'two')],
		}] };
		renderApp('/course/c', { catalog, recent: [progress('one')] });
		expect(screen.queryByText('Course complete. Well done.')).toBeNull();
	});
});
