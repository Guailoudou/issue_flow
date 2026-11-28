import { lazy, Suspense, type ComponentType } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AdminShell } from './components/organisms/AdminShell';
import { AppShell } from './components/organisms/AppShell';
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

const ProjectsPage = lazyPage(() => import('./pages/ProjectPages'), 'ProjectsPage');
const ProjectIssuesPage = lazyPage(() => import('./pages/ProjectPages'), 'ProjectIssuesPage');
const ProjectIssuePage = lazyPage(() => import('./pages/ProjectPages'), 'ProjectIssuePage');
const ProjectNewIssuePage = lazyPage(() => import('./pages/ProjectPages'), 'ProjectNewIssuePage');
const ProjectSettingsPage = lazyPage(() => import('./pages/ProjectPages'), 'ProjectSettingsPage');

function RouteLoading() {
  return <div className="flex min-h-48 items-center justify-center text-sm text-slate-600" role="status">正在加载页面…</div>;
}

export function App() {
  return (
    <Suspense fallback={<RouteLoading />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route index element={<Navigate to="/projects" replace />} />
        <Route path="p/:slug" element={<Navigate to="issues" replace />} />
        <Route path="p/:slug/issues" element={<ProjectIssuesPage />} />
        <Route path="p/:slug/issues/:number" element={<ProjectIssuePage />} />
        <Route element={<RequireAuth />}>
          <Route path="projects" element={<ProjectsPage />} />
          <Route path="p/:slug/issues/new" element={<ProjectNewIssuePage />} />
          <Route path="p/:slug/settings" element={<ProjectSettingsPage />} />
          <Route element={<AppShell />}>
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
