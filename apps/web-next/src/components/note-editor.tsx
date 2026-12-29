import { Bold, Code, Heading2, Heading3, Italic, List, ListOrdered, Underline } from 'lucide-react';
import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { insertCloze } from '@/lib/cards';
import { applyFormat, type Format } from '@/lib/markdown';

const TOOLS = (): { format: Format; label: string; icon: typeof Bold }[] => [
	{ format: 'bold', label: tr('Bold', 'Negrito'), icon: Bold },
	{ format: 'italic', label: tr('Italic', 'Itálico'), icon: Italic },
	{ format: 'underline', label: tr('Underline', 'Sublinhado'), icon: Underline },
	{ format: 'code', label: tr('Code', 'Código'), icon: Code },
	{ format: 'h2', label: tr('Heading', 'Título'), icon: Heading2 },
	{ format: 'h3', label: tr('Subheading', 'Subtítulo'), icon: Heading3 },
	{ format: 'bullets', label: tr('Bulleted list', 'Lista com marcadores'), icon: List },
	{ format: 'numbered', label: tr('Numbered list', 'Lista numerada'), icon: ListOrdered }
];

// The lesson panel's compact bar, as on the board: B I <> H • and the cloze bracket.
const COMPACT: Format[] = ['bold', 'italic', 'code', 'h2', 'bullets'];

type Props = { /** A time chip at the start of the bar and a footer row under the field: the lesson's inline note editor. */ chip?: ReactNode; footer?: ReactNode; /** Only the board's short tool set plus the cloze bracket. */ compact?: boolean; /** Focus the field when it appears: the editor opens from a click, so focus follows the person's action. */ focusOnOpen?: boolean; id: string; value: string; onChange: (value: string) => void; onKeyDown?: (event: KeyboardEvent) => void; describedBy?: string; rows?: number; label?: string; placeholder?: string };

/** A text box with a small formatting bar. The note stays plain text with Markdown marks. */
export function NoteEditor({ id, value, onChange, onKeyDown, describedBy, rows = 4, label, placeholder, focusOnOpen = false, chip, footer, compact = false }: Props) {
	const field = useRef<HTMLTextAreaElement>(null);
	useEffect(() => { if (focusOnOpen) field.current?.focus(); }, [focusOnOpen]);
	const format = (kind: Format) => {
		const element = field.current;
		if (!element) return;
		const next = applyFormat(value, element.selectionStart, element.selectionEnd, kind);
		onChange(next.value);
		// The field keeps the selection on the formatted text once React has written the new value.
		requestAnimationFrame(() => { element.focus(); element.setSelectionRange(next.start, next.end); });
	};
	const cloze = () => {
		const element = field.current;
		if (!element) return;
		const next = insertCloze(value, element.selectionStart, element.selectionEnd);
		onChange(next.value);
		requestAnimationFrame(() => { element.focus(); element.setSelectionRange(next.start, next.end); });
	};
	const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if ((event.ctrlKey || event.metaKey) && !event.altKey) {
			const lower = event.key.toLowerCase();
			if (lower === 'b') { event.preventDefault(); format('bold'); return; }
			if (lower === 'i') { event.preventDefault(); format('italic'); return; }
		}
		onKeyDown?.(event);
	};
	return (
		<div className={cn('overflow-hidden rounded-lg border border-input bg-card focus-within:border-ring', compact ? 'focus-within:ring-1 focus-within:ring-ring' : 'focus-within:ring-3 focus-within:ring-ring/50')}>
			<div role="toolbar" aria-label={tr('Formatting', 'Formatação')} aria-controls={id} className="flex flex-wrap items-center gap-0.5 border-b border-[var(--study-rule)] bg-[var(--sheet-soft)] px-1.5 py-1 text-muted-foreground touch:gap-0 touch:px-1">
				{chip}
				{TOOLS().filter(({ format: kind }) => !compact || COMPACT.includes(kind)).map(({ format: kind, label: text, icon: Icon }) => (
					// Mouse-down is cancelled so pressing a tool keeps the selection in the field.
					<Button key={kind} type="button" variant="ghost" size="icon-xs" aria-label={text} onMouseDown={(event: MouseEvent) => event.preventDefault()} onClick={() => format(kind)}><Icon /></Button>
				))}
				{compact && <Button type="button" variant="ghost" size="icon-xs" className="font-mono" aria-label={tr('Cloze', 'Lacuna')} title={tr('Wrap the selection as a blank for a card', 'Transformar a seleção em lacuna de um cartão')} onMouseDown={(event: MouseEvent) => event.preventDefault()} onClick={cloze}>[…]</Button>}
			</div>
			<textarea ref={field} id={id} aria-label={label} aria-describedby={describedBy} placeholder={placeholder} rows={rows} maxLength={10_000} value={value} onChange={(event) => onChange(event.target.value)} onKeyDown={handleKeyDown} className={cn('block w-full resize-y bg-transparent px-3 py-2.5 text-base leading-relaxed outline-none placeholder:text-muted-foreground md:text-sm', compact ? 'min-h-16' : 'min-h-[92px]')} />
			{footer && <div className="flex flex-wrap items-center gap-2 border-t border-[var(--study-rule)] px-2 py-1.5">{footer}</div>}
		</div>
	);
}
