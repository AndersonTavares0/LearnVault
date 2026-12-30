import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { ConfirmDelete } from '@/components/confirm-delete';
import { OptionSelect } from '@/components/option-select';
import { useTranscript } from '@/components/player/transcript';
import { Button } from '@/components/ui/button';
import { transcriptionKey } from '@/hooks/use-transcription';
import { getLocale, tr } from '@/lib/i18n';
import { cancelTranscription, deleteTranscription, startTranscription, TranscriptionError, type Transcription } from '@/lib/transcription';
import { credentialsChangeMessage, CREDENTIALS_CHANGE_CODE, type FileEntry } from '@/lib/transport';
import { cn } from '@/lib/utils';

/** Why the last job ended without a track (`last_error`). */
export function failureMessage(code: string): string {
	switch (code) {
		case 'source_changed': return tr('The lesson file changed while its subtitles were being generated. Try again.', 'O arquivo da aula mudou enquanto as legendas eram geradas. Tente de novo.');
		case 'audio_extraction_failed': return tr('The audio of this lesson could not be read; the file may be damaged or have no sound. Try again.', 'Não foi possível ler o áudio desta aula; o arquivo pode estar danificado ou sem som. Tente de novo.');
		case 'audio_too_large': return tr('This lesson is too long to transcribe.', 'Esta aula é longa demais para ser transcrita.');
		case 'transcription_failed': return tr('Speech recognition failed. Try again, or ask the administrator to check the server log.', 'O reconhecimento de fala falhou. Tente de novo ou peça ao administrador para ver o log do servidor.');
		case 'output_too_large': return tr('The recognized text was too large to keep. Try again with the spoken language chosen.', 'O texto reconhecido ficou grande demais para ser guardado. Tente de novo escolhendo o idioma falado.');
		case 'no_speech': return tr('No speech was found. If the lesson has speech, choose its language and try again.', 'Nenhuma fala foi encontrada. Se a aula tem fala, escolha o idioma e tente de novo.');
		case 'timed_out': return tr('Generating the subtitles took too long and was stopped. Try again when the server is less busy.', 'A geração das legendas demorou demais e foi interrompida. Tente de novo quando o servidor estiver menos ocupado.');
		default: return tr('The server could not finish the subtitles. Try again.', 'O servidor não conseguiu terminar as legendas. Tente de novo.');
	}
}

/** Why a start, cancel or delete was refused. */
export function refusalMessage(error: Error): string {
	// A network failure already carries a readable message; malformed answers get a translated one.
	if (!(error instanceof TranscriptionError)) {
		return error instanceof SyntaxError || error instanceof TypeError
			? tr('The server sent an unreadable answer. Try again.', 'O servidor enviou uma resposta ilegível. Tente de novo.')
			: error.message;
	}
	switch (error.code) {
		case 'invalid_response': return tr('The server sent an unreadable answer. Try again.', 'O servidor enviou uma resposta ilegível. Tente de novo.');
		case 'transcription_busy': {
			const running = error.running;
			return running
				? tr(`Subtitles are being generated for “${running.lessonTitle}” (${running.percent}%). The server does one lesson at a time; try again when it ends.`, `Legendas estão sendo geradas para “${running.lessonTitle}” (${running.percent}%). O servidor faz uma aula por vez; tente de novo quando terminar.`)
				: tr('Subtitles are being generated for another lesson. The server does one lesson at a time; try again when it ends.', 'Legendas estão sendo geradas para outra aula. O servidor faz uma aula por vez; tente de novo quando terminar.');
		}
		case 'transcription_unavailable': return tr('Subtitle generation is no longer set up on this server.', 'A geração de legendas não está mais configurada neste servidor.');
		case 'transcription_not_permitted': return tr('Your account is not allowed to do this. Ask an administrator.', 'Sua conta não tem permissão para isso. Fale com um administrador.');
		case 'invalid_language': return tr('That language is not supported. Choose another and try again.', 'Esse idioma não é aceito. Escolha outro e tente de novo.');
		case 'unsupported_media': return tr('This file cannot be transcribed.', 'Este arquivo não pode ser transcrito.');
		case 'subtitle_exists': return tr('This lesson already has a subtitle file. Reload the page to see it.', 'Esta aula já tem um arquivo de legenda. Recarregue a página para vê-lo.');
		case 'track_exists': return tr('Subtitles were already generated for this lesson.', 'As legendas desta aula já foram geradas.');
		case 'track_not_found': return tr('These subtitles were already deleted.', 'Essas legendas já foram excluídas.');
		case 'media_not_found': return tr('This lesson is no longer available to your account.', 'Esta aula não está mais disponível para sua conta.');
		case 'csrf_failed': return tr('The request was refused because it came from another site. Reload the page and try again.', 'A solicitação foi recusada porque veio de outro site. Recarregue a página e tente de novo.');
		case 'server busy': return tr('The server is busy. Try again in a moment.', 'O servidor está ocupado. Tente de novo em instantes.');
		case CREDENTIALS_CHANGE_CODE: return credentialsChangeMessage();
		default: return tr('That did not work. Reload the page and try again.', 'Não deu certo. Recarregue a página e tente de novo.');
	}
}

function languageName(code: string): string {
	if (code === 'auto') return tr('Detect automatically', 'Detectar automaticamente');
	const name = new Intl.DisplayNames([getLocale()], { type: 'language' }).of(code) ?? code;
	return name.charAt(0).toLocaleUpperCase(getLocale()) + name.slice(1);
}

type Props = { mediaId: string; courseId: string; status: Transcription; isAdmin: boolean; sidecar: FileEntry | null };

/** Offers, follows and manages the generated subtitles of one lesson. */
export function TranscriptionPanel({ mediaId, courseId, status, isAdmin, sidecar }: Props) {
	const client = useQueryClient();
	const { track, job, lastError, canGenerate } = status;
	// The same read the transcript makes: a sidecar with no readable line leaves the lesson without subtitles.
	const captions = useTranscript(sidecar, courseId);
	const empty = !sidecar || captions.data?.length === 0;
	const [language, setLanguage] = useState('auto');
	const [confirm, setConfirm] = useState<'regenerate' | 'delete' | null>(null);
	const languageLabel = useId();

	const reload = () => client.invalidateQueries({ queryKey: transcriptionKey(mediaId) });
	// A control that the next state removes would drop the keyboard on the page; it stays here instead.
	const group = useRef<HTMLDivElement>(null);
	const holdFocus = useRef(false);
	const clearErrors = () => { start.reset(); cancel.reset(); remove.reset(); };
	const start = useMutation({
		mutationFn: (chosen: string) => startTranscription(mediaId, chosen),
		onSuccess: (next) => { holdFocus.current = true; client.setQueryData(transcriptionKey(mediaId), next); },
		onError: () => void reload(),
		onSettled: () => setConfirm(null)
	});
	const cancel = useMutation({ mutationFn: () => cancelTranscription(mediaId), onSuccess: () => { holdFocus.current = true; return reload(); }, onError: () => void reload() });
	const remove = useMutation({ mutationFn: () => deleteTranscription(mediaId), onSuccess: () => { holdFocus.current = true; return reload(); }, onError: () => void reload(), onSettled: () => setConfirm(null) });

	const phase = !job ? 'idle' : job.percent === 0 ? 'extracting' : 'transcribing';
	const stamp = track?.createdAt ?? null;
	const offer = !job && canGenerate && (track !== null || empty);
	const manage = !job && track !== null && isAdmin;
	const error = start.error ?? cancel.error ?? remove.error;
	const visible = Boolean(job || offer || manage || lastError || error);
	const percent = job?.percent ?? 0;
	const step = percent === 0 ? tr('Extracting audio…', 'Extraindo o áudio…') : tr('Transcribing…', 'Transcrevendo…');
	// Said when the state changes, never at each percent.
	const [seen, setSeen] = useState({ phase, stamp });
	const [announcement, setAnnouncement] = useState('');
	if (seen.phase !== phase || seen.stamp !== stamp) {
		setSeen({ phase, stamp });
		setAnnouncement(phase === 'extracting' ? tr('Generating subtitles: extracting audio.', 'Gerando legendas: extraindo o áudio.')
			: phase === 'transcribing' ? tr('Generating subtitles: transcribing the audio.', 'Gerando legendas: transcrevendo o áudio.')
				: seen.stamp !== stamp ? (stamp === null ? tr('Generated subtitles deleted.', 'Legendas geradas excluídas.') : tr('Subtitles are ready.', 'As legendas estão prontas.'))
					: lastError ? '' : tr('Subtitle generation cancelled.', 'Geração de legendas cancelada.'));
	}
	useEffect(() => {
		if (!holdFocus.current) return;
		holdFocus.current = false;
		if (visible) group.current?.focus({ preventScroll: true });
	}, [phase, stamp, visible]);
	// The job may also end by itself while its Cancel button has the keyboard.
	const hadFocus = useRef(false);
	useEffect(() => {
		if (visible && phase === 'idle' && hadFocus.current && document.activeElement === document.body) group.current?.focus({ preventScroll: true });
	}, [phase, visible]);

	const form = offer && (
		<div className="flex flex-wrap items-end gap-2">
			<div className="min-w-0 space-y-1">
				<span id={languageLabel} className="block text-xs text-muted-foreground">{tr('Spoken language', 'Idioma falado')}</span>
				<OptionSelect aria-labelledby={languageLabel} items={status.languages.map((code) => ({ value: code, label: languageName(code) }))} value={language} onChange={setLanguage} size="sm" className="min-w-44" />
			</div>
			<Button type="button" size="sm" variant={track ? 'outline' : 'default'} disabled={start.isPending} onClick={() => { clearErrors(); if (track) setConfirm('regenerate'); else start.mutate(language); }}>
				{start.isPending ? tr('Starting…', 'Iniciando…') : track ? tr('Generate again', 'Gerar novamente') : tr('Generate subtitles', 'Gerar legendas')}
			</Button>
		</div>
	);

	return (
		<div ref={group} role="group" tabIndex={-1} aria-label={tr('Generated subtitles', 'Legendas geradas')} onFocus={() => { hadFocus.current = true; }} onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) hadFocus.current = false; }} className={cn('rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50', visible ? 'space-y-2' : 'sr-only')}>
			<p role="status" aria-live="polite" className="sr-only">{announcement}</p>
			{job && (
				<div className="space-y-2">
					<p className="flex items-baseline justify-between gap-3 text-sm"><span>{step}</span>{percent > 0 && <span className="text-muted-foreground tabular-nums">{percent}%</span>}</p>
					<div role="progressbar" aria-label={tr('Subtitle generation', 'Geração de legendas')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent || undefined} aria-valuetext={percent === 0 ? step : undefined} className={cn('h-1 overflow-hidden rounded-full bg-[var(--segment)]', percent === 0 && 'motion-safe:animate-pulse')}>
						<div className="h-full rounded-full bg-ink-blue" style={{ width: `${percent}%` }} />
					</div>
					<p className="text-xs text-muted-foreground">{tr('You can keep studying or leave this page; the work continues on the server.', 'Você pode continuar estudando ou sair desta página; o trabalho continua no servidor.')}</p>
					{job.canCancel && <Button type="button" variant="outline" size="sm" disabled={cancel.isPending} onClick={() => { clearErrors(); cancel.mutate(); }}>{cancel.isPending ? tr('Cancelling…', 'Cancelando…') : tr('Cancel generation', 'Cancelar geração')}</Button>}
				</div>
			)}
			{!job && lastError && <p role="alert" className="text-sm text-destructive">{failureMessage(lastError)}</p>}
			{offer && !track && <p className="text-sm text-muted-foreground">{tr('The server can generate them from the lesson audio with speech recognition. It can take several minutes.', 'O servidor pode gerá-las a partir do áudio da aula, com reconhecimento de fala. Pode levar vários minutos.')}</p>}
			{track === null ? form : (offer || manage) && (
				// Kept folded, so the lines of the transcript stay in view; a failure opens it on the way to try again.
				<details className="group" open={Boolean(lastError || error) || undefined}>
					<summary className="inline-flex min-h-8 cursor-pointer list-none items-center rounded-sm text-sm text-muted-foreground before:mr-1.5 before:text-2xs before:content-['▸'] group-open:before:content-['▾'] hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none touch:min-h-11 [&::-webkit-details-marker]:hidden">{tr('Manage generated subtitles', 'Gerenciar legendas geradas')}</summary>
					<div className="flex flex-col items-start gap-2 pt-1">
						{form}
						{manage && <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => { clearErrors(); setConfirm('delete'); }}>{tr('Delete generated subtitles', 'Excluir legendas geradas')}</Button>}
					</div>
				</details>
			)}
			{error && <p role="alert" className="text-sm text-destructive">{refusalMessage(error)}</p>}
			<ConfirmDelete
				open={confirm === 'regenerate'}
				onOpenChange={(open) => !open && setConfirm(null)}
				title={tr('Generate the subtitles again?', 'Gerar as legendas novamente?')}
				description={tr('The current generated subtitles stay until the new ones are ready, and are then replaced.', 'As legendas geradas atuais ficam até as novas ficarem prontas e então são substituídas.')}
				label={tr('Generate again', 'Gerar novamente')}
				pending={start.isPending}
				onConfirm={() => start.mutate(language)}
			/>
			<ConfirmDelete
				open={confirm === 'delete'}
				onOpenChange={(open) => !open && setConfirm(null)}
				title={tr('Delete the generated subtitles?', 'Excluir as legendas geradas?')}
				description={tr('They leave this lesson and the search. Course files are not touched.', 'Elas saem desta aula e da busca. Os arquivos do curso não são tocados.')}
				label={tr('Delete', 'Excluir')}
				pending={remove.isPending}
				onConfirm={() => remove.mutate()}
			/>
		</div>
	);
}
