import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Alert } from '../../components/atoms/Alert';
import { Button } from '../../components/atoms/Button';
import { FormField } from '../../components/atoms/FormField';
import { Input } from '../../components/atoms/Input';
import { Modal } from '../../components/atoms/Modal';
import { Select } from '../../components/atoms/Select';
import { api, jsonBody } from '../../lib/api';
import { issuesPath, useVisibleProjects, visibilityFields, visibilityNames, type Project, type ProjectVisibility } from './projects';

export function VisibilitySelect({ id, initial = 'public' }: { id: string; initial?: ProjectVisibility }) {
  return <Select id={id} name="visibility" defaultValue={initial}>
    {Object.entries(visibilityNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
  </Select>;
}

export function CreateProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated?: (project: Project) => void }) {
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: (form: FormData) => api<Project>('/admin/projects', {
      method: 'POST',
      ...jsonBody({ name: form.get('name'), slug: form.get('slug'), ...visibilityFields(form.get('visibility')) }),
    }),
    onSuccess: (project) => {
      void client.invalidateQueries({ queryKey: ['projects'] });
      void client.invalidateQueries({ queryKey: ['admin-projects'] });
      onClose();
      onCreated?.(project);
    },
  });
  return <Modal open title="添加项目" onClose={onClose}>
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      create.mutate(new FormData(event.currentTarget));
    }}>
      {create.error && <Alert message={create.error.message} />}
      <FormField label="项目名称" htmlFor="new-project-name" required><Input id="new-project-name" name="name" required maxLength={100} /></FormField>
      <FormField label="项目标识" htmlFor="new-project-slug" hint="创建后固定，使用小写字母、数字或连字符" required>
        <Input id="new-project-slug" name="slug" required maxLength={50} pattern="[a-z0-9]+(?:[\x2D][a-z0-9]+)*" placeholder="my-project" />
      </FormField>
      <FormField label="项目可见性" htmlFor="new-project-visibility"><VisibilitySelect id="new-project-visibility" /></FormField>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>取消</Button>
        <Button type="submit" loading={create.isPending}>添加项目</Button>
      </div>
    </form>
  </Modal>;
}

export function ProjectSwitcher({ slug, canCreate, onCreate }: { slug?: string; canCreate: boolean; onCreate: () => void }) {
  const projects = useVisibleProjects();
  const location = useLocation();
  function filterHref(project?: string) {
    if (location.pathname !== '/issues') return issuesPath(project);
    const filter = new URLSearchParams(location.search);
    ['project', 'page', 'label', 'milestone'].forEach((key) => filter.delete(key));
    if (project) filter.set('project', project);
    return filter.size ? `/issues?${filter}` : '/issues';
  }
  const items = projects.data?.items ?? [];
  const current = items.find((item) => item.slug === slug);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  return <div className="relative min-w-0" ref={ref}>
    <button type="button" ref={trigger} aria-expanded={open} aria-label={current ? `我的项目，当前项目 ${current.name}` : '我的项目'}
      className="flex min-h-11 max-w-44 items-center gap-1 rounded-lg px-2 text-sm font-medium text-slate-700 hover:bg-slate-100 lg:max-w-56 lg:px-3"
      onClick={() => setOpen(!open)}>
      <span className="truncate">{current?.name ?? '我的项目'}</span><ChevronDown className="size-4 shrink-0" aria-hidden="true" />
    </button>
    {open && <div className="absolute left-0 top-full z-50 mt-1 w-56 max-w-[80vw] rounded-lg border bg-white p-1 shadow-lg">
      <ul className="max-h-72 overflow-y-auto" aria-label="可访问项目">
        <li><Link to={filterHref()} aria-current={!slug ? 'page' : undefined} onClick={() => setOpen(false)}
          className={`block rounded-md px-3 py-2.5 text-sm hover:bg-slate-100 ${!slug ? 'bg-brand-50 font-semibold text-brand-800' : ''}`}>全部项目</Link></li>
        {items.map((project) => <li key={project.id}>
          <Link to={filterHref(project.slug)} aria-current={current?.slug === project.slug ? 'page' : undefined} onClick={() => setOpen(false)}
            className={`block truncate rounded-md px-3 py-2.5 text-sm hover:bg-slate-100 ${current?.slug === project.slug ? 'bg-brand-50 font-semibold text-brand-800' : ''}`}>
            {project.name}
          </Link>
        </li>)}
      </ul>
      {!items.length && <p className="px-3 py-2 text-sm text-slate-500">{projects.isPending ? '正在加载项目' : projects.isError ? '无法加载项目' : '暂无可访问项目'}</p>}
      {canCreate && <div className="mt-1 border-t pt-1">
        <button type="button" className="flex w-full items-center gap-2 rounded-md px-3 py-2.5 text-left text-sm font-medium text-brand-700 hover:bg-brand-50"
          onClick={() => { setOpen(false); onCreate(); }}><Plus className="size-4" aria-hidden="true" />添加项目</button>
      </div>}
    </div>}
  </div>;
}
