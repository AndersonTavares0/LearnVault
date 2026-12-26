import { useRef, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { hasCloze, insertCloze } from '@/lib/cards';
import { tr } from '@/lib/i18n';

type Text = { front: string; back: string };
const AREA = 'w-full resize-y rounded-lg border border-input bg-background p-2.5 text-sm leading-relaxed outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';

/** Front and back of a card, with the Cloze helper (button or Ctrl+Shift+C). Shared by new card, edit card and the session's quick edit. */
export function CardFields({ id, value, onChange, focusOnOpen = false }: { id: string; value: Text; onChange: (value: Text) => void; focusOnOpen?: boolean }) {
	const front = useRef<HTMLTextAreaElement>(null);
	const cloze = () => {
		const field = front.current;
		const next = insertCloze(value.front, field?.selectionStart ?? value.front.length, field?.selectionEnd ?? value.front.length);
		onChange({ ...value, front: next.value });
		requestAnimationFrame(() => {
			front.current?.focus();
			front.current?.setSelectionRange(next.start, next.end);
		});
	};
	const onKeyDown = (event: KeyboardEvent) => {
		if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'c') {
			event.preventDefault();
			cloze();
		}
	};
	return (
		<>
			<div className="space-y-1.5">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<Label htmlFor={`${id}-front`}>{tr('Front', 'Frente')}</Label>
					<Button type="button" variant="outline" size="xs" onClick={cloze} aria-keyshortcuts="Control+Shift+C" title={tr('Turn the selected text into a blank (Ctrl+Shift+C)', 'Transformar o texto selecionado em lacuna (Ctrl+Shift+C)')}>
						{tr('Make a blank', 'Criar lacuna')}
					</Button>
				</div>
				{/* eslint-disable-next-line jsx-a11y/no-autofocus -- the learner just asked to write this card */}
				<textarea ref={front} id={`${id}-front`} autoFocus={focusOnOpen} rows={3} maxLength={4000} required value={value.front} onKeyDown={onKeyDown} onChange={(event) => onChange({ ...value, front: event.target.value })} className={AREA} />
			</div>
			<div className="space-y-1.5">
				<Label htmlFor={`${id}-back`}>{tr('Back', 'Verso')}</Label>
				<textarea id={`${id}-back`} rows={3} maxLength={4000} required={!hasCloze(value.front)} value={value.back} onChange={(event) => onChange({ ...value, back: event.target.value })} className={AREA} />
			</div>
		</>
	);
}
