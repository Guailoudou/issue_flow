import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert } from '../../components/atoms/Alert';
import { Button } from '../../components/atoms/Button';
import { FormField } from '../../components/atoms/FormField';
import { Spinner } from '../../components/atoms/Spinner';
import { ErrorPanel } from '../../components/molecules/ErrorPanel';
import { PageHeader } from '../../components/molecules/PageHeader';
import { CreateProjectDialog, VisibilitySelect } from '../../features/projects/ProjectControls';
import { issuesPath, projectPath, visibilityFields, visibilityOf, type Project } from '../../features/projects/projects';
import { api, jsonBody } from '../../lib/api';
import { useAuth } from '../../features/auth/AuthProvider';

export function AdminProjectsPage() {
  const { user } = useAuth();
  const [creating, setCreating] = useState(false);
  const projects = useQuery({ queryKey: ['admin-projects', user?.id], queryFn: () => api<{ items: Project[] }>('/admin/projects'), enabled: user?.role === 'ADMIN', retry: false });
  if (user?.role !== 'ADMIN') return <Alert message="需要平台管理员权限" />;
  return <>
    <PageHeader title="项目管理" actions={<Button icon={<Plus className="size-4" aria-hidden="true" />} onClick={() => setCreating(true)}>添加项目</Button>} />
    {projects.isPending ? <Spinner label="正在加载项目" />
      : projects.error ? <ErrorPanel message={projects.error.message} onRetry={() => void projects.refetch()} />
      : <div className="surface divide-y">{projects.data.items.length
        ? projects.data.items.map((project) => <ProjectVisibilityRow key={project.id} project={project} />)
        : <p className="p-4 text-slate-600">暂无项目。</p>}</div>}
    {creating && <CreateProjectDialog onClose={() => setCreating(false)} />}
  </>;
}

function ProjectVisibilityRow({ project }: { project: Project }) {
  const client = useQueryClient();
  const update = useMutation({
    mutationFn: (form: FormData) => api<Project>(`/admin/projects/${encodeURIComponent(project.slug)}`, {
      method: 'PATCH', ...jsonBody(visibilityFields(form.get('visibility'))),
    }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['admin-projects'] }),
        client.invalidateQueries({ queryKey: ['projects'] }),
        client.invalidateQueries({ queryKey: ['project', project.slug] }),
        client.invalidateQueries({ queryKey: ['issues'] }),
        client.invalidateQueries({ queryKey: ['issue'] }),
      ]);
    },
  });
  return <section className="flex flex-wrap items-start justify-between gap-4 p-4">
    <div className="space-y-1">
      <h2 className="font-semibold">{!project.membersOnly || project.role ? <Link to={issuesPath(project.slug)}>{project.name}</Link> : project.name}</h2>
      <p className="text-sm text-slate-500">{project.slug}</p>
      {project.role === 'ADMIN' && <Link className="text-sm text-brand-700" to={`${projectPath(project.slug)}/settings`}>成员与项目配置</Link>}
    </div>
    <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      update.mutate(new FormData(event.currentTarget));
    }}>
      <div className="flex items-end gap-2">
        <FormField label="项目可见性" htmlFor={`visibility-${project.id}`}>
          <VisibilitySelect key={visibilityOf(project)} id={`visibility-${project.id}`} initial={visibilityOf(project)} />
        </FormField>
        <Button type="submit" loading={update.isPending}>保存</Button>
      </div>
      {update.error && <Alert message={update.error.message} />}
      {update.isSuccess && <p role="status" className="text-sm text-emerald-700">可见性已保存。</p>}
    </form>
  </section>;
}
