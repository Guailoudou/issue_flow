import { CircleDot } from 'lucide-react';
import { lazy, Suspense, type ComponentType } from 'react';
import { Navigate, Route, Routes, useParams } from 'react-router-dom';
import { EmptyState } from './components/atoms/EmptyState';
import { ErrorPanel } from './components/molecules/ErrorPanel';
import { PageHeader } from './components/molecules/PageHeader';
import { AdminShell } from './components/organisms/AdminShell';
import { AppShell } from './components/organisms/AppShell';
import { issuesPath, useVisibleProjects } from './features/projects/projects';
import { RequireAdmin, RequireAuth } from './features/auth/RouteGuards';

const lazyPage = <T extends Record<string, unknown>, K extends keyof T>(
  loader: () => Promise<T>,
  name: K,
) => lazy(async () => ({ default: (await loader())[name] as ComponentType }));

const IssueDetailPage = lazyPage(() => import('./pages/IssueDetailPage'), 'IssueDetailPage');
const IssueListPage = lazyPage(() => import('./pages/IssueListPage'), 'IssueListPage');
const LoginPage = lazyPage(() => import('./pages/LoginPage'), 'LoginPage');
const RegisterPage = lazyPage(() => import('./pages/RegisterPage'), 'RegisterPage');
const NewIssuePage = lazyPage(() => import('./pages/NewIssuePage'), 'NewIssuePage');
const NotificationsPage = lazyPage(() => import('./pages/NotificationsPage'), 'NotificationsPage');
const ApiTokensPage = lazyPage(() => import('./pages/ApiTokensPage'), 'ApiTokensPage');
const ProfilePage = lazyPage(() => import('./pages/ProfilePage'), 'ProfilePage');
const DesktopAuthorizePage = lazyPage(() => import('./pages/DesktopAuthorizePage'), 'DesktopAuthorizePage');
const ForbiddenPage = lazyPage(() => import('./pages/StatePages'), 'ForbiddenPage');
const NotFoundPage = lazyPage(() => import('./pages/StatePages'), 'NotFoundPage');
const AdminDashboardPage = lazyPage(() => import('./pages/admin/AdminDashboardPage'), 'AdminDashboardPage');
const AdminLabelsPage = lazyPage(() => import('./pages/admin/AdminLabelsPage'), 'AdminLabelsPage');
const AdminCommitActionsPage = lazyPage(() => import('./pages/admin/AdminCommitActionsPage'), 'AdminCommitActionsPage');
const AdminMilestonesPage = lazyPage(() => import('./pages/admin/AdminMilestonesPage'), 'AdminMilestonesPage');
const AdminSettingsPage = lazyPage(() => import('./pages/admin/AdminSettingsPage'), 'AdminSettingsPage');
const AdminUsersPage = lazyPage(() => import('./pages/admin/AdminUsersPage'), 'AdminUsersPage');
const AdminYunxiaoPage = lazyPage(() => import('./pages/admin/AdminYunxiaoPage'), 'AdminYunxiaoPage');
const AdminOssPage = lazyPage(() => import('./pages/admin/AdminOssPage'), 'AdminOssPage');
const AdminBackupPage = lazyPage(() => import('./pages/admin/AdminBackupPage'), 'AdminBackupPage');

const ProjectSettingsPage = lazyPage(() => import('./pages/ProjectPages'), 'ProjectSettingsPage');
const AdminProjectsPage = lazyPage(() => import('./pages/admin/AdminProjectsPage'), 'AdminProjectsPage');

function ProjectLanding() {
  const projects = useVisibleProjects();
  if (projects.isPending) return <RouteLoading />;
  const first = projects.data?.items[0];
  if (first) return <Navigate to={issuesPath(first.slug)} replace />;
  return <div className="page-container">
    <PageHeader title="Issues" />
    {projects.error ? <ErrorPanel message={projects.error.message} onRetry={() => void projects.refetch()} />
      : <div className="surface"><EmptyState icon={CircleDot} title="暂无可访问项目" description="可以从顶部菜单切换项目。" /></div>}
  </div>;
}

function IssueRoute({ page: Page }: { page: ComponentType }) {
  const { slug, number } = useParams();
  return <Page key={JSON.stringify([slug, number])} />;
}

function RouteLoading() {
  return <div className="flex min-h-48 items-center justify-center text-sm text-slate-600" role="status">正在加载页面…</div>;
}

export function App() {
  return (
    <Suspense fallback={<RouteLoading />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />

        <Route element={<AppShell />}>
          <Route index element={<ProjectLanding />} />
          <Route path="projects" element={<ProjectLanding />} />
          <Route path="p/:slug" element={<Navigate to="issues" replace />} />
          <Route path="p/:slug/issues" element={<IssueRoute page={IssueListPage} />} />
          <Route path="p/:slug/issues/:number" element={<IssueRoute page={IssueDetailPage} />} />
          <Route element={<RequireAuth />}>
            <Route path="p/:slug/issues/new" element={<IssueRoute page={NewIssuePage} />} />
            <Route path="p/:slug/settings" element={<IssueRoute page={ProjectSettingsPage} />} />
            <Route path="issues" element={<IssueListPage />} />
            <Route path="issues/new" element={<NewIssuePage />} />
            <Route path="issues/:number" element={<IssueDetailPage />} />
            <Route path="notifications" element={<NotificationsPage />} />
            <Route path="settings/api-tokens" element={<ApiTokensPage />} />
            <Route path="settings/profile" element={<ProfilePage />} />
            <Route path="desktop/authorize" element={<DesktopAuthorizePage />} />
            <Route path="desktop/pair" element={<DesktopAuthorizePage />} />
            <Route path="403" element={<ForbiddenPage />} />
            <Route element={<RequireAdmin />}>
              <Route path="admin" element={<AdminShell />}>
                <Route index element={<AdminDashboardPage />} />
                <Route path="projects" element={<AdminProjectsPage />} />
                <Route path="users" element={<AdminUsersPage />} />
                <Route path="labels" element={<AdminLabelsPage />} />
                <Route path="commit-actions" element={<AdminCommitActionsPage />} />
                <Route path="milestones" element={<AdminMilestonesPage />} />
                <Route path="yunxiao" element={<AdminYunxiaoPage />} />
                <Route path="oss" element={<AdminOssPage />} />
                <Route path="backup" element={<AdminBackupPage />} />
                <Route path="settings" element={<AdminSettingsPage />} />
              </Route>
            </Route>
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </Suspense>
  );
}
