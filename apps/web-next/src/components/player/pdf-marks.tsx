import { Download, FileDown, MessageSquareText, NotebookPen, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useDraft } from '@/components/player/study-drafts';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { marksToMarkdown, PDF_MARK_COLORS, sanitizeQuote } from '@/lib/pdf';
import { tr } from '@/lib/i18n';
import type { PdfAnnotation, PdfAnnotationColor } from '@/lib/transport';
import { cn } from '@/lib/utils';

export const MARK_COLORS = Object.keys(PDF_MARK_COLORS) as PdfAnnotationColor[];
export const colorName = (color: PdfAnnotationColor) => ({ yellow: tr('Yellow', 'Amarelo'), green: tr('Gray', 'Cinza'), blue: tr('Blue', 'Azul'), pink: tr('Pink', 'Rosa') })[color];
const kindName = (kind: PdfAnnotation['kind']) => ({ highlight: tr('Highlight', 'Destaque'), underline: tr('Underline', 'Sublinhado'), note: tr('Note', 'Nota') })[kind];

/** A row of four round swatches; the chosen one is ringed and announced by `aria-checked`. */
export function ColorSwatches({ value, onChange, label, size = 'md' }: { value: PdfAnnotationColor; onChange: (color: PdfAnnotationColor) => void; label: string; size?: 'sm' | 'md' }) {
	return (
		<div role="radiogroup" aria-label={label} className="flex items-center gap-1">
			{MARK_COLORS.map((color) => (
				<button key={color} type="button" role="radio" aria-checked={value === color} aria-label={colorName(color)} onClick={() => onChange(color)}
					className={cn('grid place-items-center rounded-full focus-visible:ring-3 focus-visible:ring-ring/60 focus-visible:outline-none', size === 'sm' ? 'size-8 touch:size-11' : 'size-11')}>
					<span className={cn('rounded-full border border-black/15', size === 'md' ? 'size-5' : 'size-4', value === color && 'ring-2 ring-foreground ring-offset-2 ring-offset-card')} style={{ backgroundColor: PDF_MARK_COLORS[color] }} />
				</button>
			))}
		</div>
	);
}

type Props = {
	title: string;
	items: PdfAnnotation[];
	page: number;
	/** Goes to the page of a mark; the id lets the reader flash that mark. */
	onGo: (page: number, annotationId?: string) => void;
	onChange: (annotationId: string, change: { color?: PdfAnnotationColor; content?: string }, onSuccess?: () => void) => void;
	onDelete: (annotationId: string) => void;
	/** Puts back a mark that was deleted in this session. */
	onRestore: (item: PdfAnnotation) => void;
	/** Saves the PDF with the marks added as annotations; absent when the document is not loaded. */
	onExportPdf?: () => void;
	/** Keeps a mark, with its page, as a lesson note. */
	onSendToNotes: (item: PdfAnnotation) => void;
	pending: boolean;
};

/**
 * The marks in this PDF, in page order: edit the note and the colour of each, jump to its page,
 * delete it, or keep them all as a Markdown file. None of it changes the PDF itself.
 */
export function PdfMarks({ title, items, page, onGo, onChange, onDelete, onRestore, onExportPdf, onSendToNotes, pending }: Props) {
	const [scope, setScope] = useState<'page' | 'all'>('all');
	const [confirming, setConfirming] = useState<PdfAnnotation | null>(null);
	// The last deleted mark can be put back until another one is deleted or the reader is closed.
	const [undo, setUndo] = useState<PdfAnnotation | null>(null);
	const shown = [...(scope === 'page' ? items.filter((item) => item.page === page) : items)].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt);
	const exportMarks = () => {
		const url = URL.createObjectURL(new Blob([marksToMarkdown(title, items)], { type: 'text/markdown' }));
		const link = document.createElement('a');
		link.href = url;
		link.download = `${title.replace(/\.pdf$/i, '')}-marks.md`;
		link.click();
		URL.revokeObjectURL(url);
	};
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-2">
				<div role="group" aria-label={tr('Show marks', 'Mostrar marcações')} className="flex gap-0.5 rounded-lg bg-[var(--segment)] p-0.5">
					{([['all', tr(`All (${items.length})`, `Todas (${items.length})`)], ['page', tr(`This page (${items.filter((item) => item.page === page).length})`, `Esta página (${items.filter((item) => item.page === page).length})`)]] as const).map(([value, text]) => (
						<button key={value} type="button" aria-pressed={scope === value} onClick={() => setScope(value)} className={cn('min-h-8 rounded-md px-2.5 touch:min-h-11 text-xs font-medium focus-visible:ring-3 focus-visible:ring-ring/60 focus-visible:outline-none', scope === value ? 'bg-card shadow-xs' : 'text-muted-foreground')}>{text}</button>
					))}
				</div>
				<Button variant="outline" size="xs" disabled={items.length === 0} onClick={exportMarks}><Download />{tr('Export as Markdown', 'Exportar Markdown')}</Button>
				{onExportPdf && <Button variant="outline" size="xs" disabled={items.length === 0} onClick={onExportPdf}><FileDown />{tr('Save PDF with marks', 'Salvar PDF com marcações')}</Button>}
			</div>
			{items.length === 0 ? (
				<p className="text-sm text-muted-foreground">{tr('No marks yet. Select text in the document to highlight it, underline it or attach a note.', 'Nenhuma marcação ainda. Selecione um texto no documento para destacá-lo, sublinhá-lo ou anexar uma nota.')}</p>
			) : shown.length === 0 ? (
				<p className="text-sm text-muted-foreground">{tr('No marks on this page.', 'Nenhuma marcação nesta página.')}</p>
			) : (
				<ul className="divide-y divide-[var(--study-rule)] border-t border-[var(--study-rule)]">
					{shown.map((item) => {
						const quote = sanitizeQuote(item.quote);
						return (
							<li key={item.annotationId} className="space-y-2 py-3">
								<div className="flex flex-wrap items-center gap-2">
									<span aria-hidden="true" className="size-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: PDF_MARK_COLORS[item.color] }} />
									<span className="text-xs text-muted-foreground">{kindName(item.kind)}</span>
									<button type="button" onClick={() => onGo(item.page, item.annotationId)} className="ml-auto min-h-6 rounded-sm px-1 touch:min-h-11 text-xs text-foreground underline underline-offset-2 focus-visible:ring-3 focus-visible:ring-ring/60 focus-visible:outline-none">{tr(`Page ${item.page}`, `Página ${item.page}`)}</button>
									<div className="flex basis-full items-center justify-end">
										<ColorSwatches size="sm" label={tr(`Color of the mark on page ${item.page}`, `Cor da marcação da página ${item.page}`)} value={item.color} onChange={(color) => onChange(item.annotationId, { color })} />
										<Button variant="ghost" size="icon-xs" aria-label={tr(`Send mark on page ${item.page} to notes`, `Enviar marcação da página ${item.page} para as notas`)} onClick={() => onSendToNotes(item)}><NotebookPen /></Button>
										<Button variant="ghost" size="icon-xs" disabled={pending} aria-label={tr(`Delete mark on page ${item.page}`, `Excluir marcação da página ${item.page}`)} onClick={() => setConfirming(item)}><Trash2 /></Button>
									</div>
								</div>
								{quote ? <blockquote className="text-sm leading-snug">{quote}</blockquote> : (
									<p className="text-sm text-muted-foreground">{tr('The selected text could not be extracted reliably. The mark is still saved on its page.', 'Não foi possível extrair o texto selecionado com segurança. A marcação continua salva na página.')}</p>
								)}
								<NoteField item={item} onSave={(content, onSuccess) => onChange(item.annotationId, { content }, onSuccess)} />
							</li>
						);
					})}
				</ul>
			)}
			<div role="status" aria-live="polite" className="empty:hidden">
				{undo && (
					<p className="flex flex-wrap items-center gap-2 rounded-xl bg-muted px-3 py-2 text-sm">
						{tr(`Mark on page ${undo.page} deleted.`, `Marcação da página ${undo.page} excluída.`)}
						<Button variant="link" size="sm" className="h-auto p-0" disabled={pending} onClick={() => { onRestore(undo); setUndo(null); }}>{tr('Undo', 'Desfazer')}</Button>
					</p>
				)}
			</div>
			<AlertDialog open={confirming !== null} onOpenChange={(open) => { if (!open) setConfirming(null); }}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{tr('Delete this mark?', 'Excluir esta marcação?')}</AlertDialogTitle>
						<AlertDialogDescription>{tr('Its note is deleted with it. You can undo this until you leave the document. The PDF itself is never changed.', 'A nota dela também é excluída. Você pode desfazer até sair do documento. O PDF em si nunca é alterado.')}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{tr('Cancel', 'Cancelar')}</AlertDialogCancel>
						<AlertDialogAction variant="destructive" onClick={() => { if (confirming) { onDelete(confirming.annotationId); setUndo(confirming); } setConfirming(null); }}>{tr('Delete mark', 'Excluir marcação')}</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

/** A note is saved when the field loses focus, and only if the text changed. A note keeps some text: the server refuses an empty one. */
function NoteField({ item, onSave }: { item: PdfAnnotation; onSave: (content: string, onSuccess: () => void) => void }) {
	const [draft, setDraft] = useDraft<{ text: string } | null>(`mark-edit:${item.annotationId}`, null);
	const text = draft?.text ?? item.content;
	const label = tr(`Note for the mark on page ${item.page}`, `Nota da marcação da página ${item.page}`);
	const commit = () => {
		if (item.kind === 'note' && !text.trim()) {
			setDraft(null);
			return;
		}
		// Keep the typed draft until the server confirms the save, so a failed request never loses it.
		if (text !== item.content) onSave(text, () => setDraft((current) => (current?.text === text ? null : current)));
		else setDraft(null);
	};
	return (
		<div className="flex items-start gap-2">
			<MessageSquareText className="mt-2.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
			<textarea aria-label={label} value={text} rows={item.kind === 'note' ? 3 : 2} maxLength={4000} placeholder={tr('Add a note…', 'Adicionar uma nota…')}
				onChange={(event) => {
					const next = event.target.value;
					setDraft(next === item.content ? null : { text: next });
				}}
				onBlur={commit}
				className="min-h-11 w-full resize-y rounded-xl border border-input bg-background px-3 py-2 text-sm focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" />
		</div>
	);
}
