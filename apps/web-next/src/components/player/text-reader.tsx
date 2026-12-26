import { useQuery } from '@tanstack/react-query';
import { QueryFailure } from '@/components/query-failure';
import { tr } from '@/lib/i18n';
import { loadText } from '@/lib/text-lesson';
import { transport, type FileEntry } from '@/lib/transport';

/**
 * Local placeholder for package B's TextReader contract (`{ file, courseId, mediaId }`).
 * Replaced by package B's full reader at merge.
 */
export function TextReader({ file, courseId, mediaId }: { file: FileEntry; courseId: string; mediaId?: string | null }) {
	const url = transport.mediaUrl(file, courseId);
	const content = useQuery({ queryKey: ['lesson-text', courseId, mediaId ?? file.mediaId ?? file.path], enabled: Boolean(url), staleTime: Infinity, queryFn: () => loadText(file, courseId) });
	if (content.isPending) return <p role="status" className="text-muted-foreground">{tr('Loading…', 'Carregando…')}</p>;
	if (content.isError) return <QueryFailure message={tr('Could not load this text.', 'Não foi possível carregar este texto.')} retry={() => void content.refetch()} />;
	return (
		// eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a box that scrolls needs the keyboard
		<article tabIndex={0} aria-label={file.name} className="rounded-lg border bg-card p-5 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none sm:max-h-[70vh] sm:overflow-auto sm:p-8">
			<pre className="mx-auto max-w-[68ch] font-sans text-base leading-[1.65] break-words whitespace-pre-wrap">{content.data.text}</pre>
			{content.data.truncated && <p className="mt-4 text-sm text-muted-foreground">{tr('This file is long; only the beginning is shown. Open it from Materials to read all of it.', 'Este arquivo é longo; só o começo é mostrado. Abra-o em Materiais para ler tudo.')}</p>}
		</article>
	);
}
