import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Alert } from '../components/atoms/Alert';
import { Button } from '../components/atoms/Button';
import { Input } from '../components/atoms/Input';
import { Spinner } from '../components/atoms/Spinner';
import { IssueExportDialog } from '../components/organisms/IssueExportDialog';
import { useAuth } from '../features/auth/AuthProvider';
import { ApiError, api, jsonBody, queryString } from '../lib/api';

type Project = { id: number; slug: string; name: string; requireLoginToView: boolean; allowNonMemberSubmit: boolean; role?: string | null };
type Author = { displayName: string };
type Issue = { number: number; title: string; body: string; state: string; updatedAt: string; author: Author };
type ProjectAttachment = { id: number; url: string; fileName: string; canDelete: boolean };
type IssueDetail = { project: Project; issue: Issue & { comments: { id: number; body: string; author: Author }[] }; canEdit: boolean };

const projectPath = (slug: string) => `/p/${encodeURIComponent(slug)}`;
const projectApi = (slug: string) => `/projects/${encodeURIComponent(slug)}`;
const labelStyle = 'grid gap-1 text-sm font-medium';
const textareaStyle = 'min-h-32 rounded-md border border-slate-300 p-3 font-normal';

function ProjectLayout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const location = useLocation();
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-6">
      <nav aria-label="项目导航" className="flex flex-wrap items-center justify-between gap-4 border-b pb-4">
        <Link className="font-semibold text-brand-700" to="/projects">我的项目</Link>
        {user ? <div className="flex items-center gap-4"><Link to="/settings/profile">{user.displayName}</Link><Button type="button" onClick={() => void logout()}>退出登录</Button></div>
          : <Link to="/login" state={{ from: location }}>登录</Link>}
      </nav>
      {children}
    </main>
  );
}

function ProjectError({ error }: { error: Error }) {
  const location = useLocation();
  if (error instanceof ApiError && error.status === 401) return <Navigate to="/login" replace state={{ from: location }} />;
  return <Alert message={error.message} />;
}

export function ProjectsPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const client = useQueryClient();
  const projects = useQuery({ queryKey: ['projects', user?.id], queryFn: () => api<{ items: Project[] }>('/projects'), retry: false });
  const create = useMutation({
    mutationFn: (form: FormData) => api<Project>('/projects', { method: 'POST', ...jsonBody({ name: form.get('name'), slug: form.get('slug') }) }),
    onSuccess: (project) => {
      void client.invalidateQueries({ queryKey: ['projects'] });
      navigate(`${projectPath(project.slug)}/issues`);
    },
  });
  return (
    <ProjectLayout>
      <h1 className="text-2xl font-semibold">我的项目</h1>
      {projects.isPending && <Spinner label="正在加载项目" />}
      {projects.error && <ProjectError error={projects.error} />}
      {projects.data && (projects.data.items.length
        ? <ul className="divide-y rounded-lg border">{projects.data.items.map((project) => <li key={project.id} className="p-4"><Link to={`${projectPath(project.slug)}/issues`}>{project.name}</Link></li>)}</ul>
        : <p>你还没有加入项目。</p>)}
      {user?.role === 'ADMIN' && (
        <form className="grid max-w-lg gap-4 rounded-lg border p-4" onSubmit={(event) => {
          event.preventDefault();
          create.mutate(new FormData(event.currentTarget));
        }}>
          <h2 className="font-semibold">创建项目</h2>
          <label className={labelStyle}>项目名称<Input name="name" required maxLength={100} /></label>
          <label className={labelStyle}>路径标识<Input name="slug" required maxLength={50} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" placeholder="alpha" /></label>
          {create.error && <Alert message={create.error.message} />}
          <Button type="submit" loading={create.isPending}>创建项目</Button>
        </form>
      )}
    </ProjectLayout>
  );
}

function ProjectHeader({ project }: { project: Project }) {
  const base = projectPath(project.slug);
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <h1 className="text-2xl font-semibold"><Link to={`${base}/issues`}>{project.name}</Link></h1>
      {project.role === 'ADMIN' && <Link to={`${base}/settings`}>项目设置</Link>}
    </div>
  );
}

export function ProjectIssuesPage() {
  const { slug = '' } = useParams();
  const { user } = useAuth();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const [exportOpen, setExportOpen] = useState(false);
  const [exported, setExported] = useState('');
  const q = params.get('q') ?? '';
  const page = params.get('page') ?? '1';
  const base = projectPath(slug);
  const list = useQuery({
    queryKey: ['project', slug, 'issues', q, page, user?.id],
    queryFn: () => api<{ project: Project; items: Issue[]; pagination: { page: number; totalPages: number } }>(`${projectApi(slug)}/issues${queryString({ q, page })}`),
    retry: false,
  });
  if (list.error) return <ProjectLayout><ProjectError error={list.error} /></ProjectLayout>;
  if (!list.data) return <ProjectLayout><Spinner label="正在加载 Issue" /></ProjectLayout>;
  const { project, items, pagination } = list.data;
  const canSubmit = project.role === 'ADMIN' || project.role === 'MEMBER' || (project.role == null && project.allowNonMemberSubmit);
  return (
    <ProjectLayout>
      <ProjectHeader project={project} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <form role="search" className="flex gap-2" key={q} onSubmit={(event) => {
          event.preventDefault();
          const search = String(new FormData(event.currentTarget).get('q') ?? '').trim();
          setParams(search ? { q: search } : {});
        }}>
          <Input name="q" aria-label="搜索 Issue" defaultValue={q} maxLength={200} />
          <Button type="submit">搜索</Button>
        </form>
        <Button type="button" variant="secondary" onClick={() => setExportOpen(true)}>导出表格</Button>
        {canSubmit && <Link className="font-medium text-brand-700" to={user ? `${base}/issues/new` : '/login'} state={{ from: { pathname: `${base}/issues/new`, search: location.search } }}>新建 Issue</Link>}
      </div>
      {exported && <p role="status">已导出 {exported}</p>}
      <IssueExportDialog open={exportOpen} endpoint={`${projectApi(slug)}/issues/export.xlsx`}
        filters={{ q, status: '', author: '', assignee: '', label: '', milestone: '', sort: 'updated-desc' }}
        onClose={() => setExportOpen(false)} onExported={setExported} />
      {items.length ? <ul className="divide-y rounded-lg border">{items.map((issue) => (
        <li key={issue.number} className="p-4">
          <Link className="font-medium" to={`${base}/issues/${issue.number}`}>{issue.title}</Link>
          <p className="text-sm text-slate-600">#{issue.number} · {issue.state === 'CLOSED' ? '已关闭' : '开放'} · {issue.author.displayName}</p>
        </li>
      ))}</ul> : <p>暂无 Issue。</p>}
      <div className="flex gap-3">
        {pagination.page > 1 && <Button type="button" onClick={() => setParams({ q, page: String(pagination.page - 1) })}>上一页</Button>}
        {pagination.page < pagination.totalPages && <Button type="button" onClick={() => setParams({ q, page: String(pagination.page + 1) })}>下一页</Button>}
      </div>
    </ProjectLayout>
  );
}

export function ProjectNewIssuePage() {
  const { slug = '' } = useParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: (form: FormData) => api<Issue>(`${projectApi(slug)}/issues`, { method: 'POST', ...jsonBody({ title: form.get('title'), body: form.get('body') }) }),
    onSuccess: (issue) => {
      void client.invalidateQueries({ queryKey: ['project', slug, 'issues'] });
      navigate(`${projectPath(slug)}/issues/${issue.number}`);
    },
  });
  return (
    <ProjectLayout>
      <Link to={`${projectPath(slug)}/issues`}>返回 Issue 列表</Link>
      <h1 className="text-2xl font-semibold">新建 Issue</h1>
      <IssueForm error={create.error} loading={create.isPending} onSubmit={create.mutate} />
    </ProjectLayout>
  );
}

function IssueForm({ issue, error, loading, onSubmit }: { issue?: Issue; error: Error | null; loading: boolean; onSubmit: (form: FormData) => void }) {
  return (
    <form className="grid gap-4" onSubmit={(event) => {
      event.preventDefault();
      onSubmit(new FormData(event.currentTarget));
    }}>
      <label className={labelStyle}>标题<Input name="title" defaultValue={issue?.title} required maxLength={200} /></label>
      <label className={labelStyle}>描述<textarea className={textareaStyle} name="body" defaultValue={issue?.body} maxLength={100_000} /></label>
      {issue && <label className={labelStyle}>状态<select name="state" defaultValue={issue.state}><option value="OPEN">开放</option><option value="CLOSED">已关闭</option></select></label>}
      {error && <ProjectError error={error} />}
      <Button type="submit" loading={loading}>{issue ? '保存修改' : '发布 Issue'}</Button>
    </form>
  );
}

export function ProjectIssuePage() {
  const { slug = '', number = '' } = useParams();
  const { user } = useAuth();
  const location = useLocation();
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const queryKey = ['project', slug, 'issue', number, user?.id];
  const endpoint = `${projectApi(slug)}/issues/${encodeURIComponent(number)}`;
  const detail = useQuery({ queryKey, queryFn: () => api<IssueDetail>(endpoint), retry: false });
  const update = useMutation({
    mutationFn: (fields: { title: FormDataEntryValue | null; body: FormDataEntryValue | null; state: FormDataEntryValue | null; updatedAt: string }) =>
      api<Issue>(endpoint, { method: 'PATCH', ...jsonBody(fields) }),
    onSuccess: async () => {
      setEditing(false);
      await Promise.all([client.invalidateQueries({ queryKey }), client.invalidateQueries({ queryKey: ['project', slug, 'issues'] })]);
    },
  });
  const comment = useMutation({
    mutationFn: (body: FormDataEntryValue | null) => api(`${endpoint}/comments`, { method: 'POST', ...jsonBody({ body }) }),
    onSuccess: () => client.invalidateQueries({ queryKey }),
  });
  if (detail.error) return <ProjectLayout><ProjectError error={detail.error} /></ProjectLayout>;
  if (!detail.data) return <ProjectLayout><Spinner label="正在加载 Issue" /></ProjectLayout>;
  const { project, issue, canEdit } = detail.data;
  const canComment = project.role === 'ADMIN' || project.role === 'MEMBER' || (project.role == null && project.allowNonMemberSubmit);
  return (
    <ProjectLayout>
      <ProjectHeader project={project} />
      <article className="space-y-3 rounded-lg border p-4">
        <h2 className="text-xl font-semibold">{issue.title} <span className="text-slate-500">#{issue.number}</span></h2>
        <p className="text-sm text-slate-600">{issue.state === 'CLOSED' ? '已关闭' : '开放'} · {issue.author.displayName}</p>
        {editing && canEdit ? (
          <IssueForm key={endpoint} issue={issue} error={update.error} loading={update.isPending} onSubmit={(form) =>
            update.mutate({ title: form.get('title'), body: form.get('body'), state: form.get('state'), updatedAt: issue.updatedAt })} />
        ) : <p className="whitespace-pre-wrap break-words">{issue.body}</p>}
        {canEdit && <Button type="button" onClick={() => setEditing(!editing)}>{editing ? '取消编辑' : '编辑 Issue'}</Button>}
      </article>
      <ProjectAttachments slug={slug} endpoint={endpoint} canUpload={canEdit} />
      <section className="space-y-4">
        <h2 className="font-semibold">评论</h2>
        {issue.comments.map((item) => <article className="rounded-lg border p-4" key={item.id}><h3 className="font-medium">{item.author.displayName}</h3><p className="whitespace-pre-wrap break-words">{item.body}</p></article>)}
        {canComment && (user ? (
          <form className="grid gap-2" onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            const form = event.currentTarget;
            comment.mutate(new FormData(form).get('body'), { onSuccess: () => form.reset() });
          }}>
            <label className={labelStyle}>发表评论<textarea className={textareaStyle} name="body" required maxLength={20_000} /></label>
            {comment.error && <ProjectError error={comment.error} />}
            <Button type="submit" loading={comment.isPending}>发表评论</Button>
          </form>
        ) : <Link to="/login" state={{ from: location }}>登录后发表评论</Link>)}
      </section>
    </ProjectLayout>
  );
}

function ProjectAttachments({ slug, endpoint, canUpload }: { slug: string; endpoint: string; canUpload: boolean }) {
  const { user } = useAuth();
  const client = useQueryClient();
  const queryKey = ['project', slug, 'attachments', endpoint, user?.id];
  const files = useQuery({
    queryKey, queryFn: () => api<{ attachments: ProjectAttachment[] }>(`${endpoint}/attachments`), retry: false,
  });
  const refresh = () => client.invalidateQueries({ queryKey });
  const upload = useMutation({
    mutationFn: (body: FormData) => api(`${endpoint}/attachments`, { method: 'POST', body }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: number) => api(`${projectApi(slug)}/attachments/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  return (
    <section className="space-y-3">
      <h2 className="font-semibold">附件</h2>
      {files.isPending && <Spinner label="正在加载附件" />}
      {files.error && <ProjectError error={files.error} />}
      {files.data?.attachments.length ? <ul className="space-y-2">{files.data.attachments.map((file) => (
        <li key={file.id} className="flex items-center gap-3">
          <a className="break-all text-brand-700" href={file.url}>{file.fileName}</a>
          {file.canDelete && <Button type="button" onClick={() => {
            if (window.confirm(`删除附件「${file.fileName}」？`)) remove.mutate(file.id);
          }}>删除</Button>}
        </li>
      ))}</ul> : null}
      {canUpload && <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        upload.mutate(new FormData(form), { onSuccess: () => form.reset() });
      }}>
        <Input aria-label="选择附件" name="file" type="file" required />
        <Button type="submit" loading={upload.isPending}>上传附件</Button>
      </form>}
      {upload.error && <ProjectError error={upload.error} />}
      {remove.error && <ProjectError error={remove.error} />}
    </section>
  );
}

export function ProjectSettingsPage() {
  const { slug = '' } = useParams();
  const { user } = useAuth();
  const client = useQueryClient();
  const endpoint = projectApi(slug);
  const settings = useQuery({ queryKey: ['project', slug, 'settings', user?.id], queryFn: () => api<Project>(endpoint), retry: false });
  const save = useMutation({
    mutationFn: (form: FormData) => api<Project>(endpoint, { method: 'PATCH', ...jsonBody({
      name: form.get('name'), requireLoginToView: form.has('requireLoginToView'), allowNonMemberSubmit: form.has('allowNonMemberSubmit'),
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
      <form className="grid max-w-lg gap-4 rounded-lg border p-4" onSubmit={(event) => {
        event.preventDefault();
        save.mutate(new FormData(event.currentTarget));
      }}>
        <label className={labelStyle}>项目名称<Input name="name" defaultValue={project.name} required maxLength={100} /></label>
        <label><input type="checkbox" name="requireLoginToView" defaultChecked={project.requireLoginToView} /> 查看 Issue 需登录</label>
        <label><input type="checkbox" name="allowNonMemberSubmit" defaultChecked={project.allowNonMemberSubmit} /> 允许已登录的非成员发布 Issue 和评论</label>
        {save.error && <ProjectError error={save.error} />}
        {save.isSuccess && <p role="status">设置已保存。</p>}
        <Button type="submit" loading={save.isPending}>保存设置</Button>
      </form>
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
      </form>
    </ProjectLayout>
  );
}
