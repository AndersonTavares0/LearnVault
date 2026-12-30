import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { timeChip } from '@/components/player/player-panel';
import { lessonNotesKey } from '@/components/player/study-notes';
import { OptionSelect } from '@/components/option-select';
import { QueryFailure } from '@/components/query-failure';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getLocale, tr } from '@/lib/i18n';
import { parseCues, type Cue } from '@/lib/palette';
import { formatDuration, subtitleLanguage } from '@/lib/player';
import { normalizeForSearch } from '@/lib/search';
import { decodeText } from '@/lib/text-lesson';
import { transport, type FileEntry } from '@/lib/transport';
import { cn } from '@/lib/utils';

const TRANSCRIPT_BYTES = 1_000_000;

/** The cues of a subtitle file, read the way the search palette reads them (.vtt and .srt only). */
export function useTranscript(file: FileEntry | null, courseId: string) {
	return useQuery({
		// A regenerated track keeps its identity and changes its address.
		queryKey: ['transcript', courseId, file?.generatedUrl ?? file?.mediaId ?? file?.path],
		enabled: Boolean(file),
		staleTime: Infinity,
		queryFn: async (): Promise<Cue[]> => {
			const { bytes } = await transport.readMediaSlice(file!, courseId, TRANSCRIPT_BYTES);
			return parseCues(decodeText(bytes));
		}
	});
}

/** Splits a cue around the words that match the search so they can be marked. */
function highlight(text: string, needle: string) {
	if (!needle) return text;
	const folded = normalizeForSearch(text);
	// Folding keeps the length of Latin text, so offsets in the folded string are valid in the original.
	if (folded.length !== text.length) return text;
	const parts: (string | { match: string })[] = [];
	let from = 0;
	for (let at = folded.indexOf(needle); at >= 0; at = folded.indexOf(needle, from)) {
		parts.push(text.slice(from, at), { match: text.slice(at, at + needle.length) });
		from = at + needle.length;
	}
	parts.push(text.slice(from));
	return parts.map((part, index) => typeof part === 'string' ? part : <mark key={index} className="rounded-[3px] bg-[var(--segment)] px-0.5 font-semibold text-inherit">{part.match}</mark>);
}

/**
 * The lesson's subtitles as a transcript: click a line to jump there, the line being played is marked
 * and followed, and a selection can become a note or a card. The file is the course's own or a generated track.
 */
export function Transcript({ file, files = [], onSelectFile, courseId, mediaId, time, onSeek, onMakeCard }: { file: FileEntry | null; files?: FileEntry[]; onSelectFile?: (mediaId: string) => void; courseId: string; mediaId: string; time: number; onSeek: (seconds: number) => void; onMakeCard?: (text: string, at: number) => void }) {
	const client = useQueryClient();
	const transcript = useTranscript(file, courseId);
	const cues = useMemo(() => transcript.data ?? [], [transcript.data]);
	const [query, setQuery] = useState('');
	const [follow, setFollow] = useState(true);
	const [current, setCurrent] = useState(0);
	const [picked, setPicked] = useState<{ text: string; at: number } | null>(null);
	const [message, setMessage] = useState('');
	const list = useRef<HTMLOListElement>(null);
	const needle = normalizeForSearch(query.trim());
	const matches = useMemo(() => (needle ? cues.flatMap((cue, index) => (normalizeForSearch(cue.text).includes(needle) ? [index] : [])) : []), [cues, needle]);
	const playing = useMemo(() => {
		let found = -1;
		for (let index = 0; index < cues.length && cues[index].start <= time; index += 1) found = index;
		return found;
	}, [cues, time]);
	const matchIndex = Math.min(current, matches.length - 1);
	const shown = matches[matchIndex] ?? -1;
	const stepMatch = (step: -1 | 1) => setCurrent((index) => (Math.min(index, matches.length - 1) + step + matches.length) % matches.length);
	const target = shown >= 0 ? shown : follow ? playing : -1;
	const locale = getLocale();
	const tracks = files.length > 0 ? files : file ? [file] : [];
	const trackItems = tracks.map((track) => {
		const language = subtitleLanguage(track.name);
		return { value: track.mediaId ?? track.path, label: language ? `${language.toUpperCase()} · ${track.name}` : track.name };
	});
	const currentTrack = file ? (file.mediaId ?? file.path) : '';

	const rows = useMemo(() => cues.map((cue, index) => (
		<li key={`${cue.start}-${index}`} data-start={cue.start} aria-current={index === playing ? 'true' : undefined} className={cn('-mx-2 grid grid-cols-[3.5rem_1fr] gap-2 rounded-[7px] px-2 py-1.5 [contain-intrinsic-size:auto_44px] [content-visibility:auto]', index === playing && 'bg-ink-blue-soft/60 shadow-[inset_2px_0_0_var(--ink-blue)]', index === shown && 'bg-ink-blue-soft', playing > index && !needle && 'text-muted-foreground')}>
			<button type="button" onClick={() => onSeek(cue.start)} aria-label={tr(`Play from ${formatDuration(cue.start)}`, `Reproduzir de ${formatDuration(cue.start)}`, locale)} className={cn(timeChip, 'min-w-11 self-start hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none touch:min-h-11')}>{formatDuration(cue.start)}</button>
			<p className="m-0 pt-0.5 text-sm leading-relaxed touch:pt-1">{highlight(cue.text, needle)}</p>
		</li>
	)), [cues, locale, needle, onSeek, playing, shown]);

	useEffect(() => {
		if (target < 0) return;
		list.current?.children[target]?.scrollIntoView?.({ block: 'nearest' }); // not in jsdom
	}, [target]);

	const saveNote = useMutation({
		mutationFn: (note: { text: string; at: number }) => transport.createNote(mediaId, note.at, note.text),
		onSuccess: () => {
			setMessage(tr('Note saved', 'Nota salva'));
			setPicked(null);
			return Promise.all([client.invalidateQueries({ queryKey: lessonNotesKey(mediaId) }), client.invalidateQueries({ queryKey: ['notes'], exact: true })]);
		}
	});
	// A selection inside the list offers its three actions; the cue it starts in gives the time.
	const pick = () => {
		const selection = window.getSelection();
		const text = selection?.toString().trim() ?? '';
		const row = selection?.anchorNode instanceof Node ? (selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode.parentElement)?.closest('li[data-start]') : null;
		setPicked(text && row && list.current?.contains(row) ? { text, at: Number((row as HTMLElement).dataset.start) } : null);
	};
	const copy = () => {
		if (!picked) return;
		void navigator.clipboard?.writeText(picked.text).then(() => setMessage(tr('Copied', 'Copiado')), () => undefined);
	};

	if (!file) {
		return <p className="text-sm text-muted-foreground">{tr('This lesson has no subtitle file (.vtt or .srt), so there is no transcript to show here.', 'Esta aula não tem legenda (.vtt ou .srt), então não há transcrição para mostrar aqui.')}</p>;
	}
	if (transcript.isPending) return <p role="status" className="text-sm text-muted-foreground">{tr('Loading transcript…', 'Carregando a transcrição…')}</p>;
	if (transcript.isError) return <QueryFailure message={transcript.error.message} retry={() => void transcript.refetch()} />;
	if (cues.length === 0) return <p className="text-sm text-muted-foreground">{tr('The subtitle file has no readable lines.', 'O arquivo de legenda não tem linhas legíveis.')}</p>;

	return (
		<div className="space-y-2.5">
			<div role="search" className="flex flex-wrap items-center gap-x-3 gap-y-1">
				<div className="relative min-w-44 flex-1">
					<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
					<Input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setCurrent(0); }} onKeyDown={(event) => { if (event.key === 'Enter' && matches.length > 0) { event.preventDefault(); stepMatch(event.shiftKey ? -1 : 1); } }} placeholder={tr('Search the transcript', 'Buscar na transcrição')} aria-label={tr('Search the transcript', 'Buscar na transcrição')} className="pl-9" />
				</div>
				{needle && <div className="flex shrink-0 items-center gap-1">
					<span role="status" className="text-xs text-muted-foreground tabular-nums">{matches.length === 0 ? tr('No match', 'Sem resultados') : tr(`${matchIndex + 1} of ${matches.length}`, `${matchIndex + 1} de ${matches.length}`)}</span>
					{matches.length > 1 && <>
						<Button type="button" variant="ghost" size="icon-xs" aria-label={tr('Previous result', 'Resultado anterior')} onClick={() => stepMatch(-1)}><ChevronUp aria-hidden="true" /></Button>
						<Button type="button" variant="ghost" size="icon-xs" aria-label={tr('Next result', 'Próximo resultado')} onClick={() => stepMatch(1)}><ChevronDown aria-hidden="true" /></Button>
					</>}
				</div>}
			</div>
			<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
				{trackItems.length > 1 && onSelectFile ? (
					<div className="flex min-w-0 items-center gap-2">
						<span className="shrink-0 text-xs text-muted-foreground">{tr('Subtitle', 'Legenda')}</span>
						<OptionSelect
							aria-label={tr('Subtitle language', 'Idioma da legenda')}
							items={trackItems}
							value={currentTrack}
							onChange={(value) => {
								const chosen = tracks.find((track) => (track.mediaId ?? track.path) === value);
								if (chosen?.mediaId) onSelectFile(chosen.mediaId);
							}}
							size="sm"
							className="max-w-48 min-w-0"
						/>
					</div>
				) : <span />}
				<label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-muted-foreground">
					<input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} className="size-4 accent-primary" />
					{tr('Follow the video', 'Seguir o vídeo')}
				</label>
			</div>
			{/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- only reads the text selection; every line has its own button */}
			<ol ref={list} aria-label={tr('Transcript', 'Transcrição')} onMouseUp={pick} onKeyUp={pick} className="m-0 flex list-none flex-col gap-0.5 p-0">
				{rows}
			</ol>
			{picked && (
				<div role="toolbar" aria-label={tr('Selection actions', 'Ações da seleção')} className="sticky bottom-2 flex w-fit gap-0.5 rounded-lg bg-[#1B1C1D] p-1 shadow-lg">
					<Button size="sm" className="bg-[#2A2B2E] text-white hover:bg-[#2A2B2E]/80" disabled={saveNote.isPending} onClick={() => saveNote.mutate(picked)}>{tr('Save note', 'Salvar nota')}</Button>
					{onMakeCard && <Button size="sm" variant="ghost" className="text-[#F4F4F5] hover:bg-white/10 hover:text-white" onClick={() => { onMakeCard(picked.text, picked.at); setPicked(null); }}>{tr('Create card', 'Criar cartão')}</Button>}
					<Button size="sm" variant="ghost" className="text-[#F4F4F5] hover:bg-white/10 hover:text-white" onClick={copy}>{tr('Copy', 'Copiar')}</Button>
				</div>
			)}
			<p role="status" aria-live="polite" className="text-xs text-muted-foreground empty:hidden">{message}</p>
			{saveNote.isError && <p role="alert" className="text-sm text-destructive">{saveNote.error.message}</p>}
			<p className="text-xs text-muted-foreground">{file.generatedUrl
				? tr('Generated automatically on this server by speech recognition. It may contain mistakes.', 'Gerada automaticamente neste servidor por reconhecimento de fala. Pode conter erros.')
				: <>{tr('Source: subtitle', 'Fonte: legenda')} <span className="font-mono">{file.name}</span> {tr('from the course folder. Nothing is generated.', 'da pasta do curso. Nada é gerado.')}</>}</p>
		</div>
	);
}
