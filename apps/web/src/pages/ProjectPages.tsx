import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { Alert } from '../components/atoms/Alert';
import { Button } from '../components/atoms/Button';
import { Input } from '../components/atoms/Input';
import { Spinner } from '../components/atoms/Spinner';
import { useAuth } from '../features/auth/AuthProvider';
import { projectApi, projectPath, type Project } from '../features/projects/projects';
import { ApiError, api, jsonBody } from '../lib/api';

const BackupSettings = lazy(async () => ({ default: (await import('./admin/AdminBackupPage')).AdminBackupPage }));
const YunxiaoSettings = lazy(async () => ({ default: (await import('./admin/AdminYunxiaoPage')).AdminYunxiaoPage }));
const CommitActionSettings = lazy(async () => ({ default: (await import('./admin/AdminCommitActionsPage')).AdminCommitActionsPage }));

type Label = { id: number; name: string; description: string; color: string };
type Milestone = { id: number; title: string; description: string; state: string; dueDate: string | null };
type Catalog = { labels: Label[]; milestones: Milestone[] };
const labelStyle = 'grid gap-1 text-sm font-medium';

function useProjectCatalog(slug: string) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['project', slug, 'catalog', user?.id],
    queryFn: () => api<Catalog>(`${projectApi(slug)}/catalog`),
    retry: false,
  });
}

function ProjectLayout({ children }: { children: ReactNode }) {
  return <div className="page-container space-y-5">{children}</div>;
}

function ProjectError({ error }: { error: Error }) {
  const location = useLocation();
  if (error instanceof ApiError && error.status === 401) return <Navigate to="/login" replace state={{ from: location }} />;
  return <Alert message={error.message} />;
}

export function ProjectSettingsPage() {
  const { slug = '' } = useParams();
  const { user } = useAuth();
  const client = useQueryClient();
  const endpoint = projectApi(slug);
  const [section, setSection] = useSearchParams();
  const settings = useQuery({ queryKey: ['project', slug, 'settings', user?.id], queryFn: () => api<Project>(endpoint), retry: false });
  const save = useMutation({
    mutationFn: (form: FormData) => api<Project>(endpoint, { method: 'PATCH', ...jsonBody({
      name: form.get('name'), allowNonMemberSubmit: form.has('allowNonMemberSubmit'),
    }) }),
    onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: ['project', slug] }), client.invalidateQueries({ queryKey: ['projects'] })]),
  });
  const addMember = useMutation({
    mutationFn: (form: FormData) => api(`${endpoint}/members`, { method: 'PUT', ...jsonBody({ username: form.get('username'), role: form.get('role') }) }),
  });
  if (settings.error) return <ProjectLayout><ProjectError error={settings.error} /></ProjectLayout>;
  if (!settings.data) return <ProjectLayout><Spinner label="正在加载项目设置" /></ProjectLayout>;
  const project = settings.data;
  if (project.role !== 'ADMIN') return <ProjectLayout><Alert message="需要项目管理员权限" /></ProjectLayout>;
  return (
    <ProjectLayout>
      <Link to={`${projectPath(slug)}/issues`}>返回 Issue 列表</Link>
      <h1 className="text-2xl font-semibold">{project.name} · 项目设置</h1>
      <nav aria-label="设置分类" className="flex gap-4">
        <Button type="button" variant="ghost" onClick={() => setSection({})}>常规</Button>
        <Button type="button" variant="ghost" onClick={() => setSection({ section: 'yunxiao' })}>云效联动</Button>
        <Button type="button" variant="ghost" onClick={() => setSection({ section: 'commit-actions' })}>提交操作</Button>
        <Button type="button" variant="ghost" onClick={() => setSection({ section: 'backup' })}>项目备份</Button>
      </nav>
      {section.get('section') === 'yunxiao' ? <Suspense fallback={<Spinner />}><YunxiaoSettings key={slug} endpoint={`${endpoint}/settings/integrations/yunxiao`} /></Suspense>
        : section.get('section') === 'commit-actions' ? <Suspense fallback={<Spinner />}><CommitActionSettings key={slug} projectEndpoint={endpoint} /></Suspense>
        : section.get('section') === 'backup' ? <Suspense fallback={<Spinner />}><BackupSettings key={slug} project={project} /></Suspense>
        : <>
      <form className="grid max-w-lg gap-4 rounded-lg border p-4" onSubmit={(event) => {
        event.preventDefault();
        save.mutate(new FormData(event.currentTarget));
      }}>
        <label className={labelStyle}>项目名称<Input name="name" defaultValue={project.name} required maxLength={100} /></label>
        <label><input type="checkbox" name="allowNonMemberSubmit" defaultChecked={project.allowNonMemberSubmit} /> 允许已登录的非成员发布 Issue 和评论</label>
        {save.error && <ProjectError error={save.error} />}
        {save.isSuccess && <p role="status">设置已保存。</p>}
        <Button type="submit" loading={save.isPending}>保存设置</Button>
      </form>
      <ProjectCatalogSettings slug={slug} />
      <form className="grid max-w-lg gap-4 rounded-lg border p-4" onSubmit={(event) => {
        event.preventDefault();
        addMember.mutate(new FormData(event.currentTarget));
      }}>
        <h2 className="font-semibold">添加成员或更新角色</h2>
        <label className={labelStyle}>用户名<Input name="username" required maxLength={100} /></label>
        <label className={labelStyle}>角色<select name="role" defaultValue="MEMBER"><option value="ADMIN">管理员</option><option value="MEMBER">成员</option><option value="VIEWER">只读成员</option></select></label>
        {addMember.error && <ProjectError error={addMember.error} />}
        {addMember.isSuccess && <p role="status">成员已更新。</p>}
        <Button type="submit" loading={addMember.isPending}>保存成员</Button>
      </form></>}
    </ProjectLayout>
  );
}


function ProjectCatalogSettings({ slug }: { slug: string }) {
  const client = useQueryClient();
  const catalog = useProjectCatalog(slug);
  const endpoint = projectApi(slug);
  const refresh = () => client.invalidateQueries({ queryKey: ['project', slug] });
  const save = useMutation({
    mutationFn: ({ kind, id, form }: { kind: 'labels' | 'milestones'; id?: number; form: FormData }) => {
      const values = Object.fromEntries(form);
      const color = form.get('color');
      if (typeof color === 'string') values.color = color.slice(1);
      const dueDate = form.get('dueDate');
      if (typeof dueDate === 'string' && dueDate) values.dueDate = new Date(`${dueDate}T00:00:00Z`).toISOString();
      else delete values.dueDate;
      return api(`${endpoint}/${kind}${id ? `/${id}` : ''}`, { method: id ? 'PATCH' : 'POST', ...jsonBody(values) });
    },
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: ({ kind, id }: { kind: 'labels' | 'milestones'; id: number }) => api(`${endpoint}/${kind}/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  if (catalog.isPending) return <Spinner label="正在加载项目标签和里程碑" />;
  if (catalog.error) return <ProjectError error={catalog.error} />;
  return <section className="grid gap-4">
    {(['labels', 'milestones'] as const).map((kind) => {
      const label = kind === 'labels';
      return <section className="grid gap-3 rounded-lg border p-4" key={kind}>
        <h2 className="font-semibold">{label ? '标签' : '里程碑'}</h2>
        {[...catalog.data[kind], null].map((item) => {
          const name = item ? ('name' in item ? item.name : item.title) : '';
          return <form className="flex flex-wrap items-end gap-3 border-t pt-3" key={item?.id ?? 'new'} onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            save.mutate({ kind, ...item && { id: item.id }, form: new FormData(form) }, {
              onSuccess: () => { if (!item) form.reset(); },
            });
          }}>
            <label className={labelStyle}>{label ? '标签名称' : '里程碑名称'}<Input name={label ? 'name' : 'title'} required defaultValue={name} /></label>
            <label className={labelStyle}>描述<Input name="description" defaultValue={item?.description} /></label>
            {label ? <label className={labelStyle}>颜色<Input name="color" type="color" defaultValue={'#' + (item && 'color' in item ? item.color.replace(/^#/, '') : '2563eb')} /></label>
              : <>
                <label className={labelStyle}>截止日期<Input name="dueDate" type="date" defaultValue={item && 'dueDate' in item ? item.dueDate?.slice(0, 10) : undefined} /></label>
                <label className={labelStyle}>状态<select name="state" defaultValue={item && 'state' in item ? item.state : 'OPEN'}><option value="OPEN">开放</option><option value="CLOSED">已关闭</option></select></label>
              </>}
            <Button type="submit" loading={save.isPending}>{item ? '保存' : '新增'}</Button>
            {item && <Button type="button" disabled={remove.isPending} onClick={() => {
              if (window.confirm(`删除「${name}」？`)) remove.mutate({ kind, id: item.id });
            }}>删除</Button>}
          </form>;
        })}
      </section>;
    })}
    {save.error && <ProjectError error={save.error} />}
    {remove.error && <ProjectError error={remove.error} />}
  </section>;
}
