import { useEffect, useState } from 'react';
import { safeStorage } from '@/app/preferences';
import { tr } from '@/lib/i18n';
import { transport, transportKind, type User } from '@/lib/transport';
import { cn } from '@/lib/utils';

const avatarKey = (userId: string) => `learnvault_avatar_${userId}`;
const AVATAR_EVENT = 'learnvault:avatar-changed';

/** The avatar version busts the browser cache after an upload; it is per user and per browser. */
export function readAvatarVersion(userId: string): number {
	if (!userId) return 0;
	try {
		return Number(safeStorage()?.getItem(avatarKey(userId)) ?? 0) || 0;
	} catch {
		return 0;
	}
}

export function writeAvatarVersion(userId: string, version: number) {
	if (!userId) return;
	try {
		if (version) safeStorage()?.setItem(avatarKey(userId), String(version));
		else safeStorage()?.removeItem(avatarKey(userId));
	} catch {
		// Without storage the avatar still shows until the next reload.
	}
	if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(AVATAR_EVENT, { detail: { userId, version, removed: !version } }));
}

export function userDisplayLabel(user: Pick<User, 'username' | 'displayName'> | null | undefined): string {
	if (user && transportKind === 'desktop') return tr('Local library', 'Biblioteca local');
	const display = user?.displayName?.trim();
	return display || user?.username || '';
}

function initialsOf(label: string): string {
	return label.trim().slice(0, 2).toUpperCase() || '?';
}

const SIZE_CLASSES = {
	sm: 'size-7 text-xs',
	md: 'size-12 text-base',
	lg: 'size-16 text-[1.375rem]'
} as const;

/**
 * Profile photo with initials fallback. Initials are drawn via CSS `::before` so they stay out of
 * button accessible names (for example `Account: <name>` in the rail).
 */
export function UserAvatar({
	user,
	size = 'sm',
	className,
	versionOverride,
	onFailed
}: {
	user: Pick<User, 'userId' | 'username' | 'displayName' | 'avatarVersion'> | null | undefined;
	size?: keyof typeof SIZE_CLASSES;
	className?: string;
	versionOverride?: number;
	onFailed?: () => void;
}) {
	const userId = user?.userId ?? '';
	const [avatarState, setAvatarState] = useState(() => ({ userId, version: readAvatarVersion(userId) }));
	const [failed, setFailed] = useState<{ userId: string; version: number } | null>(null);
	if (avatarState.userId !== userId) {
		setAvatarState({ userId, version: readAvatarVersion(userId) });
		setFailed(null);
	}
	const storedVersion = avatarState.version;

	useEffect(() => {
		const onChange = (event: Event) => {
			const detail = (event as CustomEvent<{ userId: string; version: number; removed?: boolean }>).detail;
			if (!detail || detail.userId === userId) {
				setAvatarState({ userId, version: readAvatarVersion(userId) });
				setFailed(detail?.removed ? { userId, version: 0 } : null);
			}
		};
		window.addEventListener(AVATAR_EVENT, onChange);
		return () => window.removeEventListener(AVATAR_EVENT, onChange);
	}, [userId]);

	// Server authority wins whenever `avatarVersion` is present (including `null`); localStorage only covers older servers.
	const serverVersion = user?.avatarVersion;
	const knownVersion = serverVersion !== undefined ? (serverVersion ?? 0) : storedVersion;
	const version = versionOverride !== undefined ? versionOverride : knownVersion;
	const label = userDisplayLabel(user);
	const initials = initialsOf(label);
	const hasFailed = failed !== null && failed.userId === userId && failed.version === version;
	// Skip the request when the server already confirmed there is no photo (`null`), avoiding a 404.
	const missingOnServer = versionOverride === undefined && serverVersion === null;
	const showImg = versionOverride !== 0 && !missingOnServer && !hasFailed && typeof transport.userAvatarUrl === 'function';
	const src = showImg ? transport.userAvatarUrl(version || undefined, userId || undefined) : '';

	if (src) {
		return (
			<img
				src={src}
				alt=""
				aria-hidden="true"
				onError={() => { setFailed({ userId, version }); onFailed?.(); }}
				className={cn('shrink-0 rounded-full object-cover', SIZE_CLASSES[size], className)}
			/>
		);
	}

	return (
		<span
			data-initial={initials}
			aria-hidden="true"
			className={cn(
				'grid shrink-0 place-items-center rounded-full bg-[#414346] font-semibold text-white before:content-[attr(data-initial)] dark:bg-[#34363A] dark:text-[#E9EAEB]',
				SIZE_CLASSES[size],
				className
			)}
		/>
	);
}
