import { lazy, Suspense, type ComponentType } from 'react';
import { Navigate, Route, Routes, useParams } from 'react-router-dom';
import { AdminShell } from './components/organisms/AdminShell';
import { AppShell } from './components/organisms/AppShell';
import { AdminProjectScope } from './features/projects/AdminProjectScope';
import { useAuth } from './features/auth/AuthProvider';
import { RequireAdmin, RequireAdminArea, RequireAuth } from './features/auth/RouteGuards';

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
const AdminLabelsPage = lazy(() => import('./pages/admin/AdminLabelsPage').then((page) => ({ default: page.AdminLabelsPage })));
const AdminCommitActionsPage = lazy(() => import('./pages/admin/AdminCommitActionsPage').then((page) => ({ default: page.AdminCommitActionsPage })));
const AdminMilestonesPage = lazy(() => import('./pages/admin/AdminMilestonesPage').then((page) => ({ default: page.AdminMilestonesPage })));
const AdminSettingsPage = lazyPage(() => import('./pages/admin/AdminSettingsPage'), 'AdminSettingsPage');
const AdminUsersPage = lazyPage(() => import('./pages/admin/AdminUsersPage'), 'AdminUsersPage');
const AdminYunxiaoPage = lazy(() => import('./pages/admin/AdminYunxiaoPage').then((page) => ({ default: page.AdminYunxiaoPage })));
const AdminOssPage = lazyPage(() => import('./pages/admin/AdminOssPage'), 'AdminOssPage');
const AdminBackupPage = lazy(() => import('./pages/admin/AdminBackupPage').then((page) => ({ default: page.AdminBackupPage })));

const AdminProjectsPage = lazyPage(() => import('./pages/admin/AdminProjectsPage'), 'AdminProjectsPage');

function IssueDetailRoute() {
  const { id } = useParams();
  return <IssueDetailPage key={id} />;
}

function AdminDashboardIndex() {
  const { user } = useAuth();
  return user?.role === 'ADMIN' || user?.roles?.includes('MANAGEMENT') ? <AdminDashboardPage /> : <Navigate to="/admin/projects" replace />;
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
          <Route index element={<Navigate to="/issues" replace />} />
          <Route path="projects" element={<Navigate to="/issues" replace />} />
          <Route path="issues" element={<IssueListPage />} />
          <Route path="issues/:id" element={<IssueDetailRoute />} />
          <Route element={<RequireAuth />}>
            <Route path="issues/new" element={<NewIssuePage />} />
            <Route path="notifications" element={<NotificationsPage />} />
            <Route path="settings/api-tokens" element={<ApiTokensPage />} />
            <Route path="settings/profile" element={<ProfilePage />} />
            <Route path="desktop/authorize" element={<DesktopAuthorizePage />} />
            <Route path="desktop/pair" element={<DesktopAuthorizePage />} />
            <Route path="403" element={<ForbiddenPage />} />
            <Route element={<RequireAdminArea />}>
              <Route path="admin" element={<AdminShell />}>
                <Route index element={<AdminDashboardIndex />} />
                <Route path="projects" element={<AdminProjectsPage />} />
                <Route path="labels" element={<AdminProjectScope>{(project) => <AdminLabelsPage project={project?.slug} />}</AdminProjectScope>} />
                <Route path="commit-actions" element={<AdminProjectScope>{(project) => <AdminCommitActionsPage project={project?.slug} />}</AdminProjectScope>} />
                <Route path="milestones" element={<AdminProjectScope>{(project) => <AdminMilestonesPage project={project?.slug} />}</AdminProjectScope>} />
                <Route path="yunxiao" element={<AdminProjectScope>{(project) => <AdminYunxiaoPage project={project?.slug} />}</AdminProjectScope>} />
                <Route path="backup" element={<AdminProjectScope backup>{(project) => <AdminBackupPage project={project} />}</AdminProjectScope>} />
                <Route element={<RequireAdmin />}>
                  <Route path="users" element={<AdminUsersPage />} />
                  <Route path="oss" element={<AdminOssPage />} />
                  <Route path="settings" element={<AdminSettingsPage />} />
                </Route>
              </Route>
            </Route>
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </Suspense>
  );
}
