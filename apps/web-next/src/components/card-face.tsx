import { Fragment } from 'react';
import { useLocale } from '@/hooks/use-locale';
import { tr } from '@/lib/i18n';
import { parseInline, parseMarkdown, type Inline } from '@/lib/markdown';
import { cn } from '@/lib/utils';

type ClozeToken = { index: number; answer: string; hint?: string };

const PROTECT_CLOZE_OR_CODE_RE = /(`[^`\n]+`|\{\{c([1-9]\d*)::([\s\S]*?)(?:::([\s\S]*?))?\}\})/g;
const CLOZE_PLACEHOLDER_BODY = /LVC(\d+)/;

function extractSafeClozes(source: string): { masked: string; clozes: ClozeToken[]; sentinel: string } {
	let sentinel = '\uE000';
	while (source.includes(sentinel)) sentinel += '\uE000';

	const clozes: ClozeToken[] = [];
	const normalized = source.replace(/\r\n?/g, '\n');
	const lines = normalized.split('\n');
	let inFence = false;

	const maskedLines = lines.map((line) => {
		if (/^```([a-z0-9_+-]*)\s*$/i.test(line)) {
			inFence = !inFence;
			return line;
		}
		if (inFence) return line;

		return line.replace(PROTECT_CLOZE_OR_CODE_RE, (full, _body, rawIdx?: string, rawAnswer?: string, rawHint?: string) => {
			if (!rawIdx || rawAnswer === undefined) return full;
			const answer = rawAnswer.trim();
			if (!answer) return full;
			const id = clozes.length;
			const hint = rawHint?.trim();
			clozes.push(hint ? { index: Number(rawIdx), answer, hint } : { index: Number(rawIdx), answer });
			return `${sentinel}LVC${id}${sentinel}`;
		});
	});

	return { masked: maskedLines.join('\n'), clozes, sentinel };
}

function InlineRun({ item }: { item: Inline }) {
	if (item.code) {
		return <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground">{item.text}</code>;
	}
	return (
		<span className={cn(item.bold && 'font-bold', item.italic && 'italic', item.underline && 'underline underline-offset-2')}>
			{item.text}
		</span>
	);
}

function ClozeNode({ cloze, revealed }: { cloze: ClozeToken; revealed: boolean }) {
	if (!revealed) {
		return (
			<span className="inline-flex min-w-[6.5rem] items-baseline justify-center border-b-2 border-dashed border-border-strong px-1.5 font-medium text-muted-foreground">
				<span aria-hidden="true">{cloze.hint ? `[${cloze.hint}]` : '[…]'}</span>
				<span className="sr-only">
					{cloze.hint
						? tr(`Blank ${cloze.index}, hint: ${cloze.hint}`, `Lacuna ${cloze.index}, dica: ${cloze.hint}`)
						: tr(`Blank ${cloze.index}`, `Lacuna ${cloze.index}`)}
				</span>
			</span>
		);
	}
	return (
		<mark className="border-b-2 border-ink-blue bg-transparent px-0.5 text-ink-blue-text italic">
			{parseInline(cloze.answer).map((part, idx) => (
				<InlineRun key={idx} item={part} />
			))}
		</mark>
	);
}

function CardInlines({
	items,
	clozes,
	sentinel,
	revealed
}: {
	items: Inline[];
	clozes: ClozeToken[];
	sentinel: string;
	revealed: boolean;
}) {
	const splitRe = new RegExp(`(${sentinel}LVC\\d+${sentinel})`, 'g');
	return (
		<>
			{items.map((item, index) => {
				if (item.code) return <InlineRun key={index} item={item} />;
				const parts = item.text.split(splitRe).filter(Boolean);
				const content = (
					<>
						{parts.map((part, partIndex) => {
							if (part.startsWith(sentinel) && part.endsWith(sentinel)) {
								const match = CLOZE_PLACEHOLDER_BODY.exec(part);
								const cloze = match ? clozes[Number(match[1])] : undefined;
								if (cloze) return <ClozeNode key={partIndex} cloze={cloze} revealed={revealed} />;
							}
							return <InlineRun key={partIndex} item={{ ...item, text: part }} />;
						})}
					</>
				);
				if (item.href && !item.href.startsWith('#')) {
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
							{content}
						</a>
					);
				}
				return <Fragment key={index}>{content}</Fragment>;
			})}
		</>
	);
}

/**
 * Renders flashcard front or back Markdown and Anki Cloze deletions purely with React elements.
 * User and imported text never becomes HTML.
 */
export function CardFace({ text, revealed = true, className }: { text: string; revealed?: boolean; className?: string }) {
	useLocale();
	const { masked, clozes, sentinel } = extractSafeClozes(text);
	const blocks = parseMarkdown(masked);

	return (
		<div className={cn('min-w-0 space-y-2 [overflow-wrap:anywhere]', className)}>
			{blocks.map((block, index) => {
				if (block.kind === 'heading') {
					return block.level === 2 ? (
						<h3 key={index} className="text-[0.95rem] font-semibold leading-snug">
							<CardInlines items={block.inlines} clozes={clozes} sentinel={sentinel} revealed={revealed} />
						</h3>
					) : (
						<h4 key={index} className="font-semibold leading-snug">
							<CardInlines items={block.inlines} clozes={clozes} sentinel={sentinel} revealed={revealed} />
						</h4>
					);
				}
				if (block.kind === 'list') {
					const List = block.ordered ? 'ol' : 'ul';
					return (
						<List
							key={index}
							start={block.ordered && block.start && block.start !== 1 ? block.start : undefined}
							className={cn('ml-5 space-y-1 text-left', block.ordered ? 'list-decimal' : 'list-disc')}
						>
							{block.items.map((item, itemIdx) => (
								<li key={itemIdx}>
									<CardInlines items={item} clozes={clozes} sentinel={sentinel} revealed={revealed} />
								</li>
							))}
						</List>
					);
				}
				if (block.kind === 'code') {
					return (
						<pre key={index} className="max-w-full overflow-x-auto rounded-lg border border-[var(--study-rule)] bg-panel p-3 text-left font-mono text-xs leading-relaxed text-foreground">
							<code className="[overflow-wrap:normal]">{block.code}</code>
						</pre>
					);
				}
				return (
					<p key={index}>
						{block.lines.map((line, lineIdx) => (
							<Fragment key={lineIdx}>
								{lineIdx > 0 && <br />}
								<CardInlines items={line} clozes={clozes} sentinel={sentinel} revealed={revealed} />
							</Fragment>
						))}
					</p>
				);
			})}
		</div>
	);
}
