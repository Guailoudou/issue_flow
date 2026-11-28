import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert } from '../../components/atoms/Alert';
import { Button } from '../../components/atoms/Button';
import { FormField } from '../../components/atoms/FormField';
import { Input } from '../../components/atoms/Input';
import { Modal } from '../../components/atoms/Modal';
import { Select } from '../../components/atoms/Select';
import { Spinner } from '../../components/atoms/Spinner';
import { ErrorPanel } from '../../components/molecules/ErrorPanel';
import { PageHeader } from '../../components/molecules/PageHeader';
import { useAuth } from '../../features/auth/AuthProvider';
import { CreateProjectDialog, VisibilitySelect } from '../../features/projects/ProjectControls';
import { issuesPath, useManagedProjects, visibilityFields, visibilityNames, visibilityOf, type Project } from '../../features/projects/projects';
import { api, jsonBody } from '../../lib/api';

export function AdminProjectsPage() {
  const { user } = useAuth();
  const canEditVisibility = user?.role === 'ADMIN';
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<number>();
  const projects = useManagedProjects();
  const selected = projects.data?.items.find((project) => project.id === editing);

  return <>
    <PageHeader title="项目管理" actions={canEditVisibility && <Button icon={<Plus className="size-4" aria-hidden="true" />} onClick={() => setCreating(true)}>添加项目</Button>} />
    {projects.isPending ? <Spinner label="正在加载项目" />
      : projects.error ? <ErrorPanel message={projects.error.message} onRetry={() => void projects.refetch()} />
      : <div className="surface divide-y">{projects.data.items.length ? projects.data.items.map((project) => (
        <section className="flex flex-wrap items-center justify-between gap-3 p-4" key={project.id}>
          <div className="min-w-0">
            <h2 className="truncate font-semibold">{!project.membersOnly || project.role ? <Link to={issuesPath(project.slug)}>{project.name}</Link> : project.name}</h2>
            <p className="text-sm text-slate-500">{project.slug} · {visibilityNames[visibilityOf(project)]}</p>
          </div>
          <Button variant="secondary" icon={<Pencil className="size-4" aria-hidden="true" />} onClick={() => setEditing(project.id)}>编辑</Button>
        </section>
      )) : <p className="p-4 text-slate-600">暂无项目。</p>}</div>}
    {creating && <CreateProjectDialog onClose={() => setCreating(false)} />}
    {selected && <EditProjectDialog key={selected.id} project={selected} canEditVisibility={canEditVisibility} userId={user?.id} onClose={() => setEditing(undefined)} />}
  </>;
}

function EditProjectDialog({ project, canEditVisibility, userId, onClose }: {
  project: Project; canEditVisibility: boolean; userId?: number; onClose: () => void;
}) {
  const client = useQueryClient();
  const endpoint = `/admin/projects/${encodeURIComponent(project.slug)}`;
  const update = useMutation({
    mutationFn: (form: FormData) => api<Project>(endpoint, {
      method: 'PATCH', ...jsonBody({
        name: form.get('name'), allowNonMemberSubmit: form.has('allowNonMemberSubmit'),
        ...(canEditVisibility ? visibilityFields(form.get('visibility')) : {}),
      }),
    }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['admin-projects'] }),
        client.invalidateQueries({ queryKey: ['projects'] }),
        client.invalidateQueries({ queryKey: ['issue-metadata'] }),
        client.invalidateQueries({ queryKey: ['issues'] }),
        client.invalidateQueries({ queryKey: ['issue'] }),
        client.invalidateQueries({ queryKey: ['notifications'] }),
      ]);
    },
  });
  return <Modal open title={`编辑项目 · ${project.name}`} onClose={onClose}>
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      update.mutate(new FormData(event.currentTarget));
    }}>
      <FormField label="项目名称" htmlFor="edit-project-name" required>
        <Input id="edit-project-name" name="name" defaultValue={project.name} required maxLength={100} />
      </FormField>
      {canEditVisibility ? <FormField label="项目可见性" htmlFor="edit-project-visibility">
        <VisibilitySelect id="edit-project-visibility" initial={visibilityOf(project)} />
      </FormField> : <p className="text-sm">项目可见性 · {visibilityNames[visibilityOf(project)]}</p>}
      <label className="flex items-start gap-2 text-sm">
        <input name="allowNonMemberSubmit" type="checkbox" className="mt-1" defaultChecked={project.allowNonMemberSubmit} />
        <span>允许登录的非成员提交 Issue 和评论</span>
      </label>
      {update.error && <Alert message={update.error.message} />}
      {update.isSuccess && <p role="status" className="text-sm text-emerald-700">项目设置已保存。</p>}
      <Button type="submit" loading={update.isPending}>保存设置</Button>
    </form>
    {project.role === 'ADMIN' && <ProjectMembers endpoint={`${endpoint}/members`} userId={userId} />}
  </Modal>;
}

type Member = { user: { id: number; username: string; displayName: string; active: boolean }; role: string };
const roles = [['ADMIN', '项目管理员'], ['MEMBER', '成员'], ['VIEWER', '只读成员']] as const;

function MemberRoleSelect({ defaultValue = 'MEMBER', id, label }: { defaultValue?: string; id?: string; label?: string }) {
  return <Select id={id} aria-label={label} name="role" defaultValue={defaultValue}>
    {roles.map(([role, name]) => <option key={role} value={role}>{name}</option>)}
  </Select>;
}

function ProjectMembers({ endpoint, userId }: { endpoint: string; userId?: number }) {
  const client = useQueryClient();
  const key = ['project-members', endpoint];
  const members = useQuery({ queryKey: key, queryFn: () => api<{ items: Member[] }>(endpoint), retry: false });
  const refresh = () => Promise.all([
    client.invalidateQueries({ queryKey: key }),
    client.invalidateQueries({ queryKey: ['admin-projects'] }),
    client.invalidateQueries({ queryKey: ['projects'] }),
    client.invalidateQueries({ queryKey: ['issue-metadata'] }),
  ]);
  const save = useMutation({
    mutationFn: ({ username, role }: { username: FormDataEntryValue | null; role: FormDataEntryValue | null }) => api(endpoint, { method: 'PUT', ...jsonBody({ username, role }) }),
    onSuccess: refresh,
  });
  const remove = useMutation({ mutationFn: (id: number) => api(`${endpoint}/${id}`, { method: 'DELETE' }), onSuccess: refresh });

  return <section className="mt-5 space-y-3 border-t pt-4" aria-label="项目成员">
    <h3 className="font-semibold">项目成员</h3>
    {members.isPending ? <Spinner label="正在加载成员" /> : members.error ? <Alert message={members.error.message} /> :
      <ul className="divide-y">{members.data.items.map(({ user, role }) => (
        <li key={user.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
          <div className="min-w-0 flex-1"><p className="truncate">{user.displayName}</p><p className="truncate text-slate-500">@{user.username}{!user.active ? ' · 已停用' : ''}</p></div>
          {user.id === userId ? <span>{roles.find(([value]) => value === role)?.[1]}</span> : <>
            <form className="flex items-center gap-2" onSubmit={(event) => {
              event.preventDefault();
              save.mutate({ username: user.username, role: new FormData(event.currentTarget).get('role') });
            }}>
              <MemberRoleSelect key={role} defaultValue={role} label={`${user.displayName} 的角色`} />
              <Button type="submit" variant="ghost" disabled={save.isPending || !user.active}>保存角色</Button>
            </form>
            <Button type="button" variant="ghost" disabled={remove.isPending} onClick={() => {
              if (window.confirm(`将「${user.displayName}」移出项目？`)) remove.mutate(user.id);
            }}>移除</Button>
          </>}
        </li>
      ))}</ul>}
    <form className="space-y-3" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const values = new FormData(form);
      save.mutate({ username: values.get('username'), role: values.get('role') }, { onSuccess: () => form.reset() });
    }}>
      <div className="grid gap-2 sm:grid-cols-2">
        <FormField label="用户名" htmlFor="project-member-name" required><Input id="project-member-name" name="username" maxLength={100} required /></FormField>
        <FormField label="角色" htmlFor="project-member-role"><MemberRoleSelect id="project-member-role" /></FormField>
      </div>
      {save.error && <Alert message={save.error.message} />}
      {remove.error && <Alert message={remove.error.message} />}
      <Button type="submit" variant="secondary" disabled={save.isPending}>添加成员</Button>
    </form>
  </section>;
}
