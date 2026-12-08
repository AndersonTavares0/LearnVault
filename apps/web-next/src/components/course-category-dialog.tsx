import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useStore } from '@/hooks/use-store';
import { categoryDisplayName, courseCategoriesStore, resolveCourseCategory, setCourseCategory } from '@/lib/course-categories';
import { tr } from '@/lib/i18n';
import { transport, transportKind, type CatalogNode } from '@/lib/transport';
import { keys, useCatalog, useSession } from '@/app/data';
import { safeStorage } from '@/app/preferences';

const NEW = '__new__';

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
	const client = useQueryClient();
	const canEditDescription = (transportKind === 'desktop' || session.data?.user?.role === 'admin') && typeof transport.setCourseDescription === 'function';
	const customCategories = useStore(courseCategoriesStore);
	const current = resolveCourseCategory(course, customCategories) ?? '';
	const [draft, setDraft] = useState(current);
	const [description, setDescription] = useState(course.description ?? '');
	const [creating, setCreating] = useState(false);
	const newName = useRef<HTMLInputElement>(null);
	useEffect(() => { if (creating) newName.current?.focus(); }, [creating]);

	const saveDescription = useMutation({
		mutationFn: (next: string) => transport.setCourseDescription!(courseId, next || null),
		onSuccess: () => void client.invalidateQueries({ queryKey: keys.catalog })
	});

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
		setCourseCategory(courseId, draft.trim() || null, safeStorage());
		if (canEditDescription && description.trim() !== (course.description ?? '').trim()) {
			try {
				await saveDescription.mutateAsync(description.trim());
			} catch {
				return;
			}
		}
		onClose();
	};

	const clear = () => {
		setCourseCategory(courseId, null, safeStorage());
		onClose();
	};

	return (
		<form onSubmit={save} className="space-y-4">
			<div className="space-y-2">
				<Label htmlFor={`category-input-${courseId}`}>{tr('Category', 'Categoria')}</Label>
				<div className="relative">
					<select
						id={`category-input-${courseId}`}
						value={creating ? NEW : draft}
						onChange={(event) => { if (event.target.value === NEW) { setCreating(true); setDraft(''); } else { setCreating(false); setDraft(event.target.value); } }}
						className="h-11 w-full appearance-none rounded-lg border border-input bg-transparent pr-9 pl-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 pointer-fine:h-9 dark:bg-input/30"
					>
						<option value="">{tr('No category', 'Sem categoria')}</option>
						{suggestions.map((name) => <option key={name} value={name}>{categoryDisplayName(name)}</option>)}
						<option value={NEW}>{tr('New category…', 'Nova categoria…')}</option>
					</select>
					<ChevronDown aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
				</div>
			</div>
			{creating && (
				<div className="space-y-2">
					<Label htmlFor={`category-new-${courseId}`}>{tr('New category name', 'Nome da nova categoria')}</Label>
					<Input id={`category-new-${courseId}`} ref={newName} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={tr('e.g. Backend, DevOps, Math', 'ex.: Backend, DevOps, Matemática')} maxLength={40} />
				</div>
			)}
			<div className="space-y-1.5">
				<Label htmlFor={`course-desc-${courseId}`}>{tr('Description', 'Descrição')}</Label>
				<p className="text-xs text-muted-foreground">{tr('Everyone sees it. Only administrators can edit.', 'Todos os usuários veem. Só administradores editam.')}</p>
				<textarea
					id={`course-desc-${courseId}`}
					rows={3}
					maxLength={2000}
					disabled={!canEditDescription || saveDescription.isPending}
					value={description}
					onChange={(event) => setDescription(event.target.value)}
					placeholder={tr('Short summary of what this course covers…', 'Resumo curto do que este curso cobre…')}
					className="w-full rounded-lg border border-input bg-transparent px-3 py-2 font-reading text-sm leading-relaxed outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
				/>
				{saveDescription.isError && <p role="alert" className="text-xs text-destructive">{tr('Could not save the description.', 'Não foi possível salvar a descrição.')}</p>}
			</div>
			<DialogFooter>
				{Boolean(customCategories[courseId]) && (
					<Button type="button" variant="ghost" onClick={clear} className="sm:mr-auto">
						{tr('Reset category', 'Limpar categoria')}
					</Button>
				)}
				<DialogClose render={<Button type="button" variant="outline" />}>{tr('Cancel', 'Cancelar')}</DialogClose>
				<Button type="submit" disabled={saveDescription.isPending}>{saveDescription.isPending ? tr('Saving…', 'Salvando…') : tr('Save', 'Salvar')}</Button>
			</DialogFooter>
		</form>
	);
}
