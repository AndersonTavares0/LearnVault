import { tr } from '@/lib/i18n';
import type { ReviewRating } from '@/lib/transport';

/** Anki's plain-text exchange: one card per line, front and back separated by a tab. */

export type CardText = { front: string; back: string };

export const REVIEW_RATINGS: readonly ReviewRating[] = ['again', 'hard', 'good', 'easy'] as const;

export function ratingLabel(rating: ReviewRating): string {
	switch (rating) {
		case 'again': return tr('Again', 'De novo');
		case 'hard': return tr('Hard', 'Difícil');
		case 'good': return tr('Good', 'Bom');
		case 'easy': return tr('Easy', 'Fácil');
	}
}

/** Matches backend `schedule_review` rules so rating buttons preview the exact next interval. */
export function previewIntervalLabel(intervalDays: number, rating: ReviewRating): string {
	if (rating === 'again') return tr('10m', '10 min');
	if (rating === 'hard') {
		if (intervalDays === 0) return tr('12h', '12 h');
		const next = Math.min(365, Math.max(intervalDays, Math.floor((intervalDays * 6) / 5)));
		return tr(`${next}d`, `${next} d`);
	}
	if (rating === 'good') {
		const next = intervalDays === 0 ? 1 : Math.min(365, intervalDays * 2);
		return tr(`${next}d`, `${next} d`);
	}
	const next = intervalDays === 0 ? 4 : Math.min(365, intervalDays * 3);
	return tr(`${next}d`, `${next} d`);
}

/** Most cards one import creates; a larger file is cut here and the reader is told. */
export const MAX_IMPORT_CARDS = 500;

export function cardsToTsv(cards: CardText[]): string {
	// Anki's documented headers: fields are HTML, so line breaks survive as <br> and "<b>" stays literal text;
	// every field is quoted, so one that starts with a quote is not misread.
	return ['#separator:tab', '#html:true', '#deck:LearnVault', ...cards.map((card) => `${quoted(toHtml(card.front))}\t${quoted(toHtml(card.back))}`)].join('\n');
}

const toHtml = (text: string) => text.trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\t/g, ' ').replace(/\r?\n/g, '<br>');
const quoted = (text: string) => `"${text.replace(/"/g, '""')}"`;
const unquoted = (text: string) => (text.length >= 2 && text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1).replace(/""/g, '"') : text);
const fromHtml = (text: string) => text.replace(/<br\s*\/?>/gi, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/**
 * Reads tab-separated lines (the Anki export) or `front;back` / `front,back` when a line has no
 * tab. Comment lines (`#`) and lines without both sides are skipped.
 */
export function parseCards(text: string): CardText[] {
	const cards: CardText[] = [];
	let html = false;
	const read = (raw: string) => {
		const value = unquoted(raw.trim());
		return (html ? fromHtml(value) : value).trim().slice(0, 4000);
	};
	for (const line of text.split(/\r?\n/)) {
		if (line.trim().toLowerCase() === '#html:true') html = true;
		if (!line.trim() || line.startsWith('#')) continue;
		const separator = line.includes('\t') ? '\t' : line.includes(';') ? ';' : ',';
		const index = line.indexOf(separator);
		if (index < 0) continue;
		const front = read(line.slice(0, index));
		const back = read(line.slice(index + 1));
		if (front && back) cards.push({ front, back });
	}
	return cards;
}
