import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useDraft } from '@/components/player/study-drafts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { OptionSelect } from '@/components/option-select';
import { useStore } from '@/hooks/use-store';
import { categoryDisplayName, courseCategoriesStore, resolveCourseCategory, setCourseCategory } from '@/lib/course-categories';
import { tr } from '@/lib/i18n';
import { transport, transportKind, type CatalogNode } from '@/lib/transport';
import { useCatalog, useSession, useSetCourseDescription, useSetCourseTitle } from '@/app/data';
import { safeStorage } from '@/app/preferences';

const NEW = '__new__';
const EMPTY_DESCRIPTION = { text: '' };

export function CourseCategoryDialog({
	course,
	courseId,
	open,
	onOpenChange
}: {
	course: Pick<CatalogNode, 'courseId' | 'path' | 'title' | 'sourceFolder' | 'description'>;
	courseId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{tr(`Organize “${course.title}”`, `Organizar “${course.title}”`)}</DialogTitle>
					<DialogDescription className="sr-only">{tr('Course category', 'Categoria do curso')}</DialogDescription>
				</DialogHeader>
				{open && <CategoryForm course={course} courseId={courseId} onClose={() => onOpenChange(false)} />}
			</DialogContent>
		</Dialog>
	);
}

function CategoryForm({
	course,
	courseId,
	onClose
}: {
	course: Pick<CatalogNode, 'courseId' | 'path' | 'title' | 'sourceFolder' | 'description'>;
	courseId: string;
	onClose: () => void;
}) {
	const catalog = useCatalog();
	const session = useSession();
	const manages = transportKind === 'desktop' || session.data?.user?.role === 'admin';
	const canEditDescription = manages && typeof transport.setCourseDescription === 'function';
	const canEditTitle = manages && typeof transport.setCourseTitle === 'function';
	const [title, setTitle] = useState(course.title);
	const customCategories = useStore(courseCategoriesStore);
	const current = resolveCourseCategory(course, customCategories) ?? '';
	const [draft, setDraft] = useState(current);
	const originalDescription = course.description ?? '';
	const [descriptionDraft, setDescriptionDraft] = useDraft(`course-description:${courseId}`, EMPTY_DESCRIPTION);
	const description = descriptionDraft === EMPTY_DESCRIPTION ? originalDescription : descriptionDraft.text;
	const setDescription = (text: string) => setDescriptionDraft(text === originalDescription ? EMPTY_DESCRIPTION : { text });
	const [creating, setCreating] = useState(false);
	const newName = useRef<HTMLInputElement>(null);
	useEffect(() => { if (creating) newName.current?.focus(); }, [creating]);

	const saveDescription = useSetCourseDescription();
	const saveTitle = useSetCourseTitle();
	const saving = saveDescription.isPending || saveTitle.isPending;

	const suggestions = [
		...new Set(
			[
				...(current ? [current] : []),
				...(catalog.data?.nodes ?? [])
					.map((node) => resolveCourseCategory(node, customCategories))
					.filter((name): name is string => Boolean(name))
			]
		)
	].sort((a, b) => a.localeCompare(b));

	const save = async (event: FormEvent) => {
		event.preventDefault();
		if (draft.trim() !== current) setCourseCategory(courseId, draft.trim() || null, safeStorage(), course.path);
		if (canEditTitle && title.trim() !== course.title) {
			try {
				await saveTitle.mutateAsync({ courseId, title: title.trim() || null });
			} catch {
				return;
			}
		}
		if (canEditDescription && description.trim() !== originalDescription.trim()) {
			try {
				await saveDescription.mutateAsync({ courseId, description: description.trim() || null });
			} catch {
				return;
			}
		}
		setDescriptionDraft(EMPTY_DESCRIPTION);
		onClose();
	};

	const clear = () => {
		setCourseCategory(courseId, null, safeStorage(), course.path);
		onClose();
	};

	return (
		<form onSubmit={save} className="space-y-4">
			{canEditTitle && (
				<div className="space-y-1.5">
					<Label htmlFor={`course-title-${courseId}`}>{tr('Title', 'Título')}</Label>
					<Input id={`course-title-${courseId}`} aria-describedby={`course-title-help-${courseId}`} value={title} maxLength={200} disabled={saving} onChange={(event) => setTitle(event.target.value)} />
					<p id={`course-title-help-${courseId}`} className="text-xs text-muted-foreground">{tr('Only changes how the course appears here. The folder is not renamed. Leave it blank to use the folder name.', 'Muda só como o curso aparece aqui. A pasta não é renomeada. Deixe em branco para usar o nome da pasta.')}</p>
					{saveTitle.isError && <p role="alert" className="text-xs text-destructive">{saveTitle.error.message}</p>}
				</div>
			)}
			<div className="space-y-2">
				<Label htmlFor={`category-input-${courseId}`}>{tr('Category', 'Categoria')}</Label>
				<OptionSelect
					id={`category-input-${courseId}`}
					className="w-full"
					value={creating ? NEW : draft}
					onChange={(value) => { setCreating(value === NEW); setDraft(value === NEW ? '' : value); }}
					items={[
						{ value: '', label: tr('No category', 'Sem categoria') },
						...suggestions.map((name) => ({ value: name, label: categoryDisplayName(name) })),
						{ value: NEW, label: tr('New category…', 'Nova categoria…') }
					]}
				/>
			</div>
			{creating && (
				<div className="space-y-2">
					<Label htmlFor={`category-new-${courseId}`}>{tr('New category name', 'Nome da nova categoria')}</Label>
					<Input id={`category-new-${courseId}`} ref={newName} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={tr('e.g. Backend, DevOps, Math', 'ex.: Backend, DevOps, Matemática')} maxLength={40} />
				</div>
			)}
			{canEditDescription && (
				<div className="space-y-1.5">
					<Label htmlFor={`course-desc-${courseId}`}>{tr('Description', 'Descrição')}</Label>
					<p id={`course-desc-help-${courseId}`} className="text-xs text-muted-foreground">{tr('Everyone sees it. Only administrators can edit.', 'Todos os usuários veem. Só administradores editam.')}</p>
					<textarea
						id={`course-desc-${courseId}`}
						aria-describedby={`course-desc-help-${courseId}`}
						rows={4}
						maxLength={2000}
						disabled={saveDescription.isPending}
						value={description}
						onChange={(event) => setDescription(event.target.value)}
						placeholder={tr('Short summary of what this course covers…', 'Resumo curto do que este curso cobre…')}
						className="w-full rounded-lg border border-input bg-card px-3 py-2 text-base leading-relaxed outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 md:text-sm"
					/>
					{saveDescription.isError && <p role="alert" className="text-xs text-destructive">{tr('Could not save the description.', 'Não foi possível salvar a descrição.')}</p>}
				</div>
			)}
			<DialogFooter>
				{Boolean(customCategories[courseId] || (course.path && customCategories[course.path])) && (
					<Button type="button" variant="ghost" onClick={clear} className="sm:mr-auto">
						{tr('Reset category', 'Limpar categoria')}
					</Button>
				)}
				<DialogClose render={<Button type="button" variant="outline" onClick={() => setDescriptionDraft(EMPTY_DESCRIPTION)} />}>{tr('Cancel', 'Cancelar')}</DialogClose>
				<Button type="submit" disabled={saving}>{saving ? tr('Saving…', 'Salvando…') : tr('Save', 'Salvar')}</Button>
			</DialogFooter>
		</form>
	);
}
