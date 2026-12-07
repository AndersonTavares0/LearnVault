import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useStore } from '@/hooks/use-store';
import { courseCategoriesStore, resolveCourseCategory, setCourseCategory } from '@/lib/course-categories';
import { tr } from '@/lib/i18n';
import type { CatalogNode } from '@/lib/transport';
import { useCatalog } from '@/app/data';
import { safeStorage } from '@/app/preferences';

const NEW = '__new__';

export function CourseCategoryDialog({
	course,
	courseId,
	open,
	onOpenChange
}: {
	course: Pick<CatalogNode, 'courseId' | 'path' | 'title' | 'sourceFolder'>;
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
	course: Pick<CatalogNode, 'courseId' | 'path' | 'title' | 'sourceFolder'>;
	courseId: string;
	onClose: () => void;
}) {
	const catalog = useCatalog();
	const customCategories = useStore(courseCategoriesStore);
	const current = resolveCourseCategory(course, customCategories) ?? '';
	const [draft, setDraft] = useState(current);
	const [creating, setCreating] = useState(false);
	const newName = useRef<HTMLInputElement>(null);
	useEffect(() => { if (creating) newName.current?.focus(); }, [creating]);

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

	const save = (event: FormEvent) => {
		event.preventDefault();
		setCourseCategory(courseId, draft.trim() || null, safeStorage());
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
						{suggestions.map((name) => <option key={name} value={name}>{name}</option>)}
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
			<DialogFooter>
				{Boolean(customCategories[courseId]) && (
					<Button type="button" variant="ghost" onClick={clear} className="sm:mr-auto">
						{tr('Reset category', 'Limpar categoria')}
					</Button>
				)}
				<DialogClose render={<Button type="button" variant="outline" />}>{tr('Cancel', 'Cancelar')}</DialogClose>
				<Button type="submit">{tr('Save', 'Salvar')}</Button>
			</DialogFooter>
		</form>
	);
}
