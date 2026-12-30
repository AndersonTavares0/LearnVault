import { MoreHorizontal } from 'lucide-react';
import { useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { CourseCategoryDialog } from '@/components/course-category-dialog';
import { CourseCover } from '@/components/course-cover';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useStore } from '@/hooks/use-store';
import { formatCount } from '@/lib/catalog';
import { coverColorsStore, coverIndex, setCourseCoverColor } from '@/lib/cover';
import { tr } from '@/lib/i18n';
import { COVER_ACCEPT, MAX_COVER_BYTES, isCredentialsChange, transportKind, type CatalogNode } from '@/lib/transport';
import { cn } from '@/lib/utils';
import { useCourseCover, useRemoveCourse, useResetCourseOrder } from '@/app/data';

const COVER_SWATCHES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

type Props = {
	course: CatalogNode;
	courseId: string;
	lessons: number;
	compact?: boolean;
	className?: string;
	onRemoved?: () => void;
	/** Off for a learner or a remote course: the menu keeps only what is personal (category and `children`). */
	canManage?: boolean;
	/** The bordered 48px trigger that stands beside a large button. */
	outline?: boolean;
	/** Menu items of the page that shows the menu. */
	children?: ReactNode;
};

function actionError(error: unknown, fallback: string): string {
	if (isCredentialsChange(error)) {
		return tr('Change your password on the server before managing courses.', 'Troque sua senha no servidor antes de gerenciar cursos.');
	}
	return fallback;
}

/** The course menu, in the library and on the course page. */
export function CourseManagement({ course, courseId, lessons, compact = false, className, onRemoved, canManage = true, outline = false, children }: Props) {
	const remove = useRemoveCourse();
	const reset = useResetCourseOrder();
	const navigate = useNavigate();
	const [confirming, setConfirming] = useState(false);
	const [categorizing, setCategorizing] = useState(false);
	const [coverOpen, setCoverOpen] = useState(false);
	useStore(coverColorsStore);
	const activeSwatch = coverIndex(courseId, course.title);
	const [message, setMessage] = useState('');
	const [typed, setTyped] = useState('');
	const cover = useCourseCover();
	const fileInput = useRef<HTMLInputElement>(null);
	const report = { onError: (error: Error) => setMessage(actionError(error, tr('Could not update the course.', 'Não foi possível atualizar o curso.'))) };
	const changeCover = (file?: File) => cover.change.mutate({ courseId, file }, { ...report, onSuccess: () => setMessage(tr('Cover updated.', 'Capa atualizada.')) });
	const pickFile = (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = '';
		if (!file) return;
		if (!COVER_ACCEPT.split(',').includes(file.type)) return setMessage(tr('Choose a PNG, JPEG or WebP image.', 'Escolha uma imagem PNG, JPEG ou WebP.'));
		if (file.size > MAX_COVER_BYTES) return setMessage(tr('The image is larger than 4 MiB.', 'A imagem tem mais de 4 MiB.'));
		changeCover(file);
	};
	const finishRemoval = () => onRemoved ? onRemoved() : navigate('/', { replace: true });

	return (
		<>
			<input ref={fileInput} type="file" accept={COVER_ACCEPT} onChange={pickFile} className="sr-only" tabIndex={-1} aria-hidden="true" />
			<DropdownMenu>
				<DropdownMenuTrigger render={
					<Button
						variant={compact && !outline ? 'ghost' : 'outline'}
						size={outline ? 'icon-lg' : compact ? 'icon' : 'default'}
						className={className}
						{...(compact ? { 'aria-label': canManage ? tr(`Manage ${course.title}`, `Gerenciar ${course.title}`) : tr('Course options', 'Opções do curso') } : {})}
					/>
				}>
					{compact ? <MoreHorizontal aria-hidden="true" /> : tr('Manage course', 'Gerenciar curso')}
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="min-w-60">
					<DropdownMenuItem onClick={() => setCategorizing(true)}>
						{canManage ? tr('Edit title and details', 'Editar título e detalhes') : tr('Set category', 'Definir categoria')}
					</DropdownMenuItem>
					{children}
					{canManage && <>
					<DropdownMenuSeparator />
					<DropdownMenuItem disabled={reset.isPending} onClick={() => reset.mutate(courseId, {
						onSuccess: (changed) => setMessage(changed ? tr('Lesson order restored.', 'Ordem das aulas restaurada.') : tr('Lesson order was already at its default.', 'A ordem das aulas já estava no padrão.')),
						onError: (error) => setMessage(actionError(error, tr('Could not restore lesson order.', 'Não foi possível restaurar a ordem das aulas.')))
					})}>
						{tr('Restore lesson order', 'Restaurar ordem das aulas')}
					</DropdownMenuItem>
					<DropdownMenuItem disabled={cover.change.isPending} onClick={() => setCoverOpen(true)}>
						{course.coverVersion ? tr('Change cover', 'Trocar capa') : tr('Add cover', 'Adicionar capa')}
					</DropdownMenuItem>
					{Boolean(course.coverVersion) && (
						<DropdownMenuItem disabled={cover.remove.isPending} onClick={() => cover.remove.mutate(courseId, {
							...report,
							onSuccess: (removed) => setMessage(removed ? tr('Cover removed.', 'Capa removida.') : tr('This course has no custom cover.', 'Este curso não tem uma capa personalizada.'))
						})}>
							{tr('Remove cover', 'Remover capa')}
						</DropdownMenuItem>
					)}
					<DropdownMenuItem variant="destructive" onClick={() => setConfirming(true)}>{tr('Remove course', 'Remover curso')}</DropdownMenuItem>
					</>}
				</DropdownMenuContent>
			</DropdownMenu>
			<p role="status" aria-live="polite" className="basis-full text-sm text-muted-foreground empty:hidden">{message}</p>
			<AlertDialog open={confirming} onOpenChange={(open) => { setConfirming(open); if (!open) setTyped(''); }}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{tr(`Remove “${course.title}” from the library?`, `Remover “${course.title}” da biblioteca?`)}</AlertDialogTitle>
						<AlertDialogDescription>
							{tr(
								`The course and its ${formatCount(lessons, 'lesson', 'lessons')} leave the library for every user. The original files on disk are not deleted, and importing the folder again brings it back.`,
								`O curso e suas ${formatCount(lessons, 'aula', 'aulas')} saem da biblioteca de todos os usuários. Os arquivos originais no disco não são apagados, e importar a pasta de novo traz o curso de volta.`
							)}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<div className="space-y-1.5">
						<Label htmlFor={`remove-confirm-${courseId}`} className="block leading-snug font-medium">{tr('Type ', 'Digite ')}<span className="font-mono text-xs">{course.title}</span>{tr(' to confirm', ' para confirmar')}</Label>
						<Input id={`remove-confirm-${courseId}`} value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" spellCheck={false} />
					</div>
					{remove.error && <p role="alert" className="text-sm text-destructive">{actionError(remove.error, tr('Could not remove the course.', 'Não foi possível remover o curso.'))}</p>}
					<AlertDialogFooter>
						<AlertDialogCancel>{tr('Cancel', 'Cancelar')}</AlertDialogCancel>
						<AlertDialogAction variant="destructive" disabled={remove.isPending || typed.trim() !== course.title.trim()} onClick={() => remove.mutate(courseId, { onSuccess: finishRemoval })}>
							{remove.isPending ? tr('Removing…', 'Removendo…') : tr('Remove course', 'Remover curso')}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
			<CourseCategoryDialog course={course} courseId={courseId} open={categorizing} onOpenChange={setCategorizing} />
			<Dialog open={coverOpen} onOpenChange={setCoverOpen}>
				<DialogContent className="sm:max-w-[480px]">
					<DialogHeader>
						<DialogTitle className="font-heading text-lg font-medium">{tr(`Cover for “${course.title}”`, `Capa de “${course.title}”`)}</DialogTitle>
					</DialogHeader>
					<div className="flex flex-col gap-5 sm:flex-row">
						<CourseCover course={course} profile="preview" className="mx-auto w-32 shrink-0 self-start sm:mx-0" />
						<div className="flex min-w-0 flex-1 flex-col gap-3">
							<div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border-strong bg-[var(--sheet-soft)] px-4 py-5 text-center">
								<p className="text-xs text-muted-foreground">{tr('Choose an image for this course', 'Escolha uma imagem para este curso')}</p>
								<Button type="button" variant="outline" size="sm" disabled={cover.change.isPending} onClick={() => (transportKind === 'desktop' ? changeCover() : fileInput.current?.click())}>
									{tr('Choose file', 'Escolher arquivo')}
								</Button>
								<p className="text-2xs text-muted-foreground">{tr('3:4 · JPG, PNG or WebP up to 4 MB', '3:4 · JPG, PNG ou WebP até 4 MB')}</p>
							</div>
							<div role="group" aria-label={tr('Generated cover colors', 'Cores da capa gerada')} className="flex flex-wrap items-center gap-1.5">
								{COVER_SWATCHES.map((slot) => (
									<button
										key={slot}
										type="button"
										aria-label={tr(`Cover color ${slot + 1}`, `Cor da capa ${slot + 1}`)}
										aria-pressed={activeSwatch === slot}
										onClick={() => setCourseCoverColor(courseId, slot)}
										className={cn(
											`cover-plate cover-g${slot} size-7 touch:size-11 rounded-md shadow-none transition-transform focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none`,
											activeSwatch === slot && 'ring-2 ring-foreground ring-offset-2 ring-offset-background'
										)}
									/>
								))}
							</div>
						</div>
					</div>
					<div className="flex flex-wrap items-center justify-between gap-2 pt-2">
						{course.coverVersion ? (
							<Button type="button" variant="ghost" size="sm" disabled={cover.remove.isPending} onClick={() => cover.remove.mutate(courseId, { ...report, onSuccess: () => setMessage(tr('Cover removed.', 'Capa removida.')) })}>
								{tr('Use generated cover', 'Usar capa gerada')}
							</Button>
						) : <span />}
						<Button type="button" onClick={() => setCoverOpen(false)}>{tr('Done', 'Concluir')}</Button>
					</div>
				</DialogContent>
			</Dialog>
		</>
	);
}
