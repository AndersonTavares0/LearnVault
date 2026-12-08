import { useQuery } from '@tanstack/react-query';
import { getVersion } from '@tauri-apps/api/app';
import { buttonVariants } from '@/components/ui/button';
import { tr } from '@/lib/i18n';
import { SettingsGroup, SettingsRow } from './rows';

const loadVersion = __LEARNVAULT_TRANSPORT__ === 'desktop'
	? getVersion
	: async (): Promise<string> => {
		const response = await fetch('/api/healthz');
		if (!response.ok) throw new Error(tr('Version unavailable.', 'Versão indisponível.'));
		const { version } = await response.json();
		return version;
	};

export function AboutSettings() {
	const version = useQuery({ queryKey: ['app-version'], queryFn: loadVersion, staleTime: Infinity, retry: false });

	return (
		<SettingsGroup>
			<SettingsRow
				label="LearnVault"
				help={<span role="status">{version.data
					? tr(`Version ${version.data}`, `Versão ${version.data}`)
					: version.isPending
						? tr('Loading version…', 'Carregando versão…')
						: tr('Version unavailable.', 'Versão indisponível.')}</span>}
			>
				{null}
			</SettingsRow>
			<SettingsRow label={tr('Project repository', 'Repositório do projeto')} help={tr('LearnVault only reads your course folders.', 'O LearnVault apenas lê suas pastas de cursos.')}>
				<a href="https://github.com/AndersonTavares0/LearnVault" target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'outline' })}>
					{tr('Open', 'Abrir')}<span className="sr-only"> {tr('Project repository', 'Repositório do projeto')}</span>
				</a>
			</SettingsRow>
		</SettingsGroup>
	);
}
