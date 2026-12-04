import { Fragment } from 'react';
import { parseMarkdown, type Inline } from '@/lib/markdown';
import { cn } from '@/lib/utils';

const Inlines = ({ items }: { items: Inline[] }) => (
	<>
		{items.map((item, index) => item.code ? (
			<code key={index} className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground">{item.text}</code>
		) : (
			<span key={index} className={cn(item.bold && 'font-bold', item.italic && 'italic', item.underline && 'underline underline-offset-2')}>{item.text}</span>
		))}
	</>
);

/** Note text as headings, lists and paragraphs. React draws every piece, so it is never raw HTML. */
export function Markdown({ text, className }: { text: string; className?: string }) {
	return (
		<div className={cn('min-w-0 space-y-2 [overflow-wrap:anywhere]', className)}>
			{parseMarkdown(text).map((block, index) => {
				if (block.kind === 'heading') return block.level === 2 ? <h3 key={index} className="text-[0.95rem] font-semibold leading-snug"><Inlines items={block.inlines} /></h3> : <h4 key={index} className="font-semibold leading-snug"><Inlines items={block.inlines} /></h4>;
				if (block.kind === 'list') {
					const List = block.ordered ? 'ol' : 'ul';
					return <List key={index} className={cn('ml-5 space-y-1', block.ordered ? 'list-decimal' : 'list-disc')}>{block.items.map((item, i) => <li key={i}><Inlines items={item} /></li>)}</List>;
				}
				if (block.kind === 'code') {
					return (
						<pre key={index} className="max-w-full overflow-x-auto rounded-lg border border-[var(--study-rule)] bg-panel p-3 font-mono text-xs leading-relaxed text-foreground">
							<code className="[overflow-wrap:normal]">{block.code}</code>
						</pre>
					);
				}
				return <p key={index}>{block.lines.map((line, i) => <Fragment key={i}>{i > 0 && <br />}<Inlines items={line} /></Fragment>)}</p>;
			})}
		</div>
	);
}
