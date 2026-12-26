import { Check } from 'lucide-react';
import { useState } from 'react';
import { Segmented, SettingsGroup, SettingsRow, SettingsSelect } from './rows';
import { SwitchCard } from './switch-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useLocale } from '@/hooks/use-locale';
import { useStore } from '@/hooks/use-store';
import { ACCENT_PRESETS, appearanceStore, CARD_STYLES, darkAccent, DENSITIES, FONTS, HOME_LAYOUTS, PAGE_WIDTHS, RADII, readableAccent, resetAppearance, resolveTheme, REWARD_COLORS, SIDEBARS, SURFACE_SWATCHES, SURFACES, TEXT_SIZES, THEMES, updateAppearance, type Appearance } from '@/lib/appearance';
import { LOCALE_LABELS, LOCALES, setLocale, tr } from '@/lib/i18n';
import { persistLibraryView } from '@/lib/library-view';
import { playerPreferencesScope, readPlayerPreferences, writePlayerPreferences } from '@/lib/player-preferences';
import type { PdfTheme } from '@/lib/pdf';
import { transportKind } from '@/lib/transport';
import { cn } from '@/lib/utils';
import { safeStorage } from '@/app/preferences';

const accentNames = (): Record<(typeof ACCENT_PRESETS)[number]['id'], string> => ({ cobalt: tr('Cobalt', 'Cobalto'), ink: tr('Ink', 'Tinta'), terracotta: tr('Terracotta', 'Terracota'), plum: tr('Plum', 'Ameixa') });

const surfaceNames = (): Record<(typeof SURFACES)[number], string> => ({
	paper: tr('Reading room', 'Sala de leitura'),
	warm: tr('Warm paper', 'Papel quente'),
	stone: tr('Cool stone', 'Pedra neutra'),
	crisp: tr('Crisp contrast', 'Alto contraste'),
	sepia: tr('Kindle sepia', 'Sépia de leitura')
});

/** One round swatch (44px target) in a colour row; the name is the accessible name and the tooltip. */
function Swatch({ name, selected, color, edge, square = false, onClick }: { name: string; selected: boolean; color: string; edge?: string; square?: boolean; onClick: () => void }) {
	return (
		<button type="button" aria-pressed={selected} aria-label={name} title={name} onClick={onClick} className="grid size-11 place-items-center rounded-full focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
			<span aria-hidden="true" className={cn('grid size-7 place-items-center border transition-shadow', square ? 'rounded-md text-foreground' : 'rounded-full text-brand-foreground', selected ? 'ring-2 ring-foreground ring-offset-2 ring-offset-background' : 'ring-1 ring-border')} style={{ backgroundColor: color, borderColor: edge ?? color }}>
				{selected && <Check className="size-3.5" />}
			</span>
		</button>
	);
}

/**
 * Customize: the colour, shape, size and layout of the app, and which parts of the habit tools show.
 * Every change applies at once and is kept in this browser only.
 */
export function AppearanceSettings({ userId }: { userId?: string | null }) {
	const locale = useLocale();
	// The reading background is the PDF reader's saved theme (per user, this browser).
	const readerScope = playerPreferencesScope(transportKind, userId);
	const [readerTheme, setReaderTheme] = useState<PdfTheme>(() => readPlayerPreferences(safeStorage(), readerScope).pdfTheme);
	const changeReaderTheme = (pdfTheme: PdfTheme) => { setReaderTheme(pdfTheme); writePlayerPreferences(safeStorage(), readerScope, { ...readPlayerPreferences(safeStorage(), readerScope), pdfTheme }); };
	const value = useStore(appearanceStore);
	const [custom, setCustom] = useState(value.accent);
	const change = (patch: Partial<Appearance>) => updateAppearance(patch, safeStorage());
	const dark = resolveTheme(value.theme) === 'dark';
	const applied = dark ? darkAccent(custom) : readableAccent(custom);
	const validCustom = /^#[0-9A-F]{6}$/.test(custom);
	const accentName = ACCENT_PRESETS.find((preset) => preset.hex === value.accent);
	const themes = { light: tr('Light', 'Claro'), dark: tr('Dark', 'Escuro'), system: tr('Follow the system', 'Seguir o sistema') };
	const surfaces = surfaceNames();
	return (
		<div className="space-y-10">
			<SettingsGroup title={tr('Color', 'Cor')}>
				<SettingsRow label={tr('Theme', 'Tema')} group className="sm:items-start">
					<div className="grid w-full grid-cols-[repeat(auto-fit,minmax(4.75rem,1fr))] gap-3 sm:w-[28rem]">
						{THEMES.map((option) => (
							<button key={option} type="button" aria-pressed={option === value.theme} onClick={() => change({ theme: option })} className={cn('space-y-1.5 rounded-lg p-1 text-left text-sm focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none', option === value.theme ? 'ring-2 ring-foreground' : 'ring-1 ring-border hover:ring-border-strong')}>
								<span aria-hidden="true" className="flex h-14 overflow-hidden rounded-md" style={{ background: option === 'light' ? '#F4F4F1' : option === 'dark' ? '#17181A' : 'linear-gradient(90deg,#F4F4F1 50%,#17181A 50%)' }}>
									<span className="m-2 mt-3 block h-1.5 w-1/2 rounded-full" style={{ background: option === 'light' ? '#2A2B2E' : '#E8E8E6' }} />
								</span>
								<span className="block px-1 pb-0.5">{themes[option]}</span>
							</button>
						))}
					</div>
				</SettingsRow>
				<SettingsRow label={tr('Surface palette', 'Paleta de fundo')} help={surfaces[value.surface]} group>
					<div className="flex flex-wrap sm:justify-end">
						{SURFACES.map((surface) => {
							const swatch = SURFACE_SWATCHES[surface];
							return <Swatch key={surface} name={surfaces[surface]} selected={value.surface === surface} color={dark ? swatch.dark : swatch.light} edge={dark ? swatch.edgeDark : swatch.edgeLight} square onClick={() => change({ surface })} />;
						})}
					</div>
				</SettingsRow>
				<SettingsRow label={tr('Accent color', 'Cor de destaque')} help={accentName ? accentNames()[accentName.id] : tr(`In use: ${value.accent}.`, `Em uso: ${value.accent}.`)} group>
					<div className="flex flex-wrap sm:justify-end">
						{ACCENT_PRESETS.map((preset) => (
							<Swatch key={preset.id} name={accentNames()[preset.id]} selected={value.accent === preset.hex} color={dark ? preset.dark : preset.hex} onClick={() => { change({ accent: preset.hex }); setCustom(preset.hex); }} />
						))}
					</div>
				</SettingsRow>
				<SettingsRow label={tr('Your own color', 'Sua própria cor')} htmlFor="accent-custom" help={validCustom && applied !== custom ? (dark ? tr(`On the dark page this color shows as ${applied}, so text on it stays readable.`, `No tema escuro esta cor aparece como ${applied}, para o texto continuar legível.`) : tr(`This color is too light for white text, so it is used as ${applied}.`, `Esta cor é clara demais para texto branco, então será usada como ${applied}.`)) : undefined}>
					<input aria-label={tr('Pick a color', 'Escolher uma cor')} type="color" value={custom} onChange={(event) => { const hex = event.target.value.toUpperCase(); setCustom(hex); change({ accent: hex }); }} className="size-11 cursor-pointer rounded-lg border border-input bg-card p-1 ring-1 ring-border" />
					<Input id="accent-custom" value={custom} onChange={(event) => setCustom(event.target.value.toUpperCase())} spellCheck={false} maxLength={7} className="w-28 font-mono" />
					<Button variant="outline" disabled={!validCustom} onClick={() => change({ accent: custom })}>{tr('Use this color', 'Usar esta cor')}</Button>
				</SettingsRow>
				{readerScope && (
					<Segmented label={tr('Reading background', 'Fundo da leitura')} help={tr('Applies to PDFs and text lessons.', 'Vale para PDF e aulas em texto.')} options={['paper', 'sepia', 'night'] as const} value={readerTheme} text={(option) => ({ paper: tr('Paper', 'Papel'), sepia: tr('Sepia', 'Sépia'), night: tr('Night', 'Noite') })[option]} onChange={changeReaderTheme} />
				)}
			</SettingsGroup>

			<SettingsGroup title={tr('Text and spacing', 'Texto e espaço')}>
				<Segmented label={tr('Text size', 'Tamanho do texto')} help={tr('Affects the whole interface.', 'Afeta toda a interface.')} options={TEXT_SIZES} value={value.textSize} text={(option) => ({ small: tr('Small', 'Pequeno'), medium: tr('Medium', 'Médio'), large: tr('Large', 'Grande'), xlarge: tr('Extra large', 'Extra grande') })[option]} onChange={(textSize) => change({ textSize })} />
				<Segmented label={tr('Density', 'Densidade')} help={tr('Compact shows more lessons per screen.', 'Compacta mostra mais aulas por tela.')} options={DENSITIES} value={value.density} text={(option) => (option === 'comfortable' ? tr('Comfortable', 'Confortável') : tr('Compact', 'Compacta'))} onChange={(density) => change({ density })} />
				<SettingsRow label={tr('Font', 'Fonte')} help={tr('Used in titles, notes and long texts.', 'Usada em títulos, notas e textos longos.')}>
					<SettingsSelect label={tr('Font', 'Fonte')} options={FONTS.map((option) => ({ value: option, label: ({ sans: tr('Serif titles', 'Títulos com serifa'), modern: tr('All sans-serif', 'Tudo sem serifa'), system: tr('System font', 'Fonte do sistema'), serif: tr('Reading serif', 'Serifada de leitura') })[option] }))} value={value.font} onChange={(font) => change({ font })} />
				</SettingsRow>
				<SwitchCard label={tr('Reduce motion & animations', 'Reduzir animações e movimento')} checked={value.reduceMotion} onChange={(reduceMotion) => change({ reduceMotion })} />
			</SettingsGroup>

			<SettingsGroup title={tr('Region', 'Região')}>
				<SettingsRow label={tr('Language', 'Idioma')} help={tr('Menus, study dates, and exports follow your choice.', 'Menus, datas de estudo e exportações seguem este idioma.')}>
					<SettingsSelect label={tr('Language', 'Idioma')} options={LOCALES.map((option) => ({ value: option, label: LOCALE_LABELS[option] }))} value={locale} onChange={setLocale} />
				</SettingsRow>
			</SettingsGroup>

			<div id="home" className="scroll-mt-6 space-y-6">
				<SettingsGroup title={tr('My learning layout', 'Layout do Início')}>
					<Segmented
						label={tr('Default My learning view', 'Visualização padrão do Início')}
						options={HOME_LAYOUTS}
						value={value.homeLayout}
						text={(option) => (option === 'grid' ? tr('Grid', 'Grade') : tr('List', 'Lista'))}
						onChange={(homeLayout) => {
							change({ homeLayout });
							persistLibraryView(safeStorage(), homeLayout === 'list' ? 'list' : 'covers');
						}}
					/>
					<Segmented label={tr('Course content in a lesson', 'Conteúdo do curso na aula')} options={SIDEBARS} value={value.sidebar} text={(option) => (option === 'right' ? tr('On the right', 'À direita') : tr('On the left', 'À esquerda'))} onChange={(sidebar) => change({ sidebar })} />
				</SettingsGroup>
				<fieldset className="min-w-0">
					<legend className="mb-1 text-sm font-semibold">{tr('What My learning shows', 'O que o Início mostra')}</legend>
					<div className="grid gap-x-10 overflow-hidden rounded-xl border border-[var(--study-rule)] bg-card px-5 sm:grid-cols-2 [&>label]:border-b [&>label]:border-[var(--study-rule)] [&>label:nth-last-child(-n+1)]:border-b-0 sm:[&>label:nth-last-child(-n+2)]:border-b-0">
						<SwitchCard label={tr('Continue learning row', 'Linha “Continuar estudando”')} checked={value.showContinue} onChange={(showContinue) => change({ showContinue })} />
						<SwitchCard label={tr('Weekly goal', 'Meta semanal')} checked={value.showGoal} onChange={(showGoal) => change({ showGoal })} />
						<SwitchCard label={tr('Streak', 'Sequência')} checked={value.showStreak} onChange={(showStreak) => change({ showStreak })} />
						<SwitchCard label={tr('Level and XP', 'Nível e XP')} checked={value.showXp} onChange={(showXp) => change({ showXp })} />
						<SwitchCard label={tr('Badges', 'Emblemas')} checked={value.showBadges} onChange={(showBadges) => change({ showBadges })} />
						<SwitchCard label={tr('Bookmarks', 'Favoritos')} checked={value.showBookmarks} onChange={(showBookmarks) => change({ showBookmarks })} />
						<SwitchCard label={tr('Course progress bars', 'Barras de progresso nos cursos')} checked={value.showProgress} onChange={(showProgress) => change({ showProgress })} />
						<SwitchCard label={tr('Course categories', 'Categorias dos cursos')} checked={value.showCategories} onChange={(showCategories) => change({ showCategories })} />
					</div>
				</fieldset>
			</div>

			<details className="group">
				<summary className="flex min-h-11 w-fit cursor-pointer list-none items-center text-sm font-semibold marker:hidden [&::-webkit-details-marker]:hidden">{tr('Advanced', 'Avançado')}</summary>
				<div className="pt-2">
					<SettingsGroup>
						<Segmented label={tr('Corners', 'Cantos')} options={RADII} value={value.radius} text={(option) => ({ square: tr('Square', 'Retos'), soft: tr('Soft', 'Suaves'), round: tr('Round', 'Arredondados') })[option]} onChange={(radius) => change({ radius })} />
						<Segmented label={tr('Card style', 'Estilo dos cartões')} options={CARD_STYLES} value={value.cardStyle} text={(option) => ({ bordered: tr('Bordered', 'Com borda'), elevated: tr('Elevated', 'Elevado'), soft: tr('Soft fill', 'Fundo suave') })[option]} onChange={(cardStyle) => change({ cardStyle })} />
						<Segmented label={tr('Page width', 'Largura da página')} options={PAGE_WIDTHS} value={value.pageWidth} text={(option) => ({ focused: tr('Focused', 'Focada'), standard: tr('Standard', 'Padrão'), wide: tr('Wide', 'Ampla') })[option]} onChange={(pageWidth) => change({ pageWidth })} />
						<Segmented label={tr('Rewards (streak, XP, badges)', 'Recompensas (sequência, XP, emblemas)')} options={REWARD_COLORS} value={value.reward} text={(option) => (option === 'amber' ? tr('Amber', 'Âmbar') : tr('Same as accent', 'Igual ao destaque'))} onChange={(reward) => change({ reward })} />
					</SettingsGroup>
				</div>
			</details>

			<Button variant="ghost" onClick={() => { const next = resetAppearance(safeStorage()); persistLibraryView(safeStorage(), 'covers'); setCustom(next.accent); }}>{tr('Reset to the default look', 'Voltar ao visual padrão')}</Button>
		</div>
	);
}
