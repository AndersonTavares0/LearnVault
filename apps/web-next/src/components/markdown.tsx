import { createContext, Fragment, useContext, useMemo, type ReactNode } from 'react';
import { tr } from '@/lib/i18n';
import { parseDocumentMarkdown, type DocumentListBlock, type Inline } from '@/lib/markdown';
import { cn } from '@/lib/utils';

const Untrusted = createContext<((text: string) => ReactNode) | null>(null);

const Inlines = ({ items }: { items: Inline[] }) => {
	const untrusted = useContext(Untrusted);
	const show = (text: string) => (untrusted ? untrusted(text) : text);
	return (
		<>
			{items.map((item, index) => {
				if (item.code) {
					return <code key={index} className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground">{item.text}</code>;
				}
				if (item.image) {
					return (
						<span key={index} className="italic text-muted-foreground">
							{item.text ? tr(`Image: ${item.text}`, `Imagem: ${item.text}`) : tr('Image', 'Imagem')}
						</span>
					);
				}
				if (item.href && !item.href.startsWith('#')) {
					// Never followed: the label could say anything, so the address is what the reader sees.
					if (untrusted) return <span key={index}>{show(item.text)} ({item.href})</span>;
					const external = item.href.startsWith('http://') || item.href.startsWith('https://');
					const mailto = item.href.toLowerCase().startsWith('mailto:');
					return (
						<a
							key={index}
							href={item.href}
							target={external ? '_blank' : undefined}
							rel={external || mailto ? 'noopener noreferrer' : undefined}
							className="underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current"
						>
							{item.text}
						</a>
					);
				}
				return (
					<span key={index} className={cn(item.bold && 'font-bold', item.italic && 'italic', item.underline && 'underline underline-offset-2')}>
						{show(item.text)}
					</span>
				);
			})}
		</>
	);
};

function MarkdownList({ block }: { block: DocumentListBlock }) {
	const List = block.ordered ? 'ol' : 'ul';
	const hasTasks = block.items.some((item) => item.checked !== undefined);
	return (
		<List
			start={block.ordered && block.start && block.start !== 1 ? block.start : undefined}
			className={cn('space-y-1', hasTasks ? 'ml-1 list-none' : cn('ml-5', block.ordered ? 'list-decimal' : 'list-disc'))}
		>
			{block.items.map((item, i) => (
				<li key={i} className={cn(item.checked !== undefined && 'flex items-start gap-2')}>
					{item.checked !== undefined && (
						<input
							type="checkbox"
							checked={item.checked}
							disabled
							aria-label={item.checked ? tr('Completed task', 'Tarefa concluída') : tr('Open task', 'Tarefa em aberto')}
							className="mt-1 size-3.5 shrink-0 accent-foreground"
						/>
					)}
					<div className="min-w-0 flex-1 space-y-1">
						<Inlines items={item.inlines} />
						{item.children?.map((child, childIndex) => <MarkdownList key={childIndex} block={child} />)}
					</div>
				</li>
			))}
		</List>
	);
}

/**
 * Markdown rendered strictly to React elements, never raw HTML. h1 in the file renders as h2 because the page title is h1.
 * `untrustedText` is for text neither the learner nor the course wrote (a model's answer): links stay text, and each
 * run of plain text goes through it.
 */
export function Markdown({ text, className, untrustedText }: { text: string; className?: string; untrustedText?: (text: string) => ReactNode }) {
	const blocks = useMemo(() => parseDocumentMarkdown(text), [text]);
	const body = (
		<div className={cn('min-w-0 space-y-2 [overflow-wrap:anywhere]', className)}>
			{blocks.map((block, index) => {
				if (block.kind === 'heading') {
					if (block.level === 1) return <h2 key={index} className="text-[1.25em] font-semibold leading-snug"><Inlines items={block.inlines} /></h2>;
					if (block.level === 2) return <h3 key={index} className="text-[1.08em] font-semibold leading-snug"><Inlines items={block.inlines} /></h3>;
					if (block.level === 3) return <h4 key={index} className="font-semibold leading-snug"><Inlines items={block.inlines} /></h4>;
					return <h5 key={index} className="text-[0.95em] font-semibold leading-snug"><Inlines items={block.inlines} /></h5>;
				}
				if (block.kind === 'list') return <MarkdownList key={index} block={block} />;
				if (block.kind === 'code') {
					return (
						// Wide code scrolls sideways, so the keyboard needs a way in.
						// eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
						<pre key={index} tabIndex={0} className="max-w-full overflow-x-auto rounded-lg border border-[var(--study-rule)] bg-panel p-3 font-mono text-xs leading-relaxed text-foreground">
							<code className="[overflow-wrap:normal]">{block.code}</code>
						</pre>
					);
				}
				if (block.kind === 'quote') {
					return (
						<blockquote key={index} className="border-l-2 border-[var(--border-strong)] pl-3 text-muted-foreground">
							{block.lines.map((line, i) => <Fragment key={i}>{i > 0 && <br />}<Inlines items={line} /></Fragment>)}
						</blockquote>
					);
				}
				if (block.kind === 'rule') return <hr key={index} className="border-[var(--study-rule)]" />;
				if (block.kind === 'table') {
					return (
						<div key={index} className="max-w-full overflow-x-auto">
							<table className="w-full border-collapse text-left text-sm">
								<thead>
									<tr className="border-b border-[var(--study-rule)]">
										{block.headers.map((cell, i) => <th key={i} className="px-2.5 py-1.5 font-semibold"><Inlines items={cell} /></th>)}
									</tr>
								</thead>
								<tbody className="divide-y divide-[var(--study-rule)]">
									{block.rows.map((row, r) => (
										<tr key={r}>
											{row.map((cell, c) => <td key={c} className="px-2.5 py-1.5"><Inlines items={cell} /></td>)}
										</tr>
									))}
								</tbody>
							</table>
						</div>
					);
				}
				return <p key={index}>{block.lines.map((line, i) => <Fragment key={i}>{i > 0 && <br />}<Inlines items={line} /></Fragment>)}</p>;
			})}
		</div>
	);
	return untrustedText ? <Untrusted value={untrustedText}>{body}</Untrusted> : body;
}
