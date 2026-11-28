import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { Spinner } from '../../components/atoms/Spinner';
import { useManagedProjects } from '../projects/projects';
import { useAuth } from './AuthProvider';
export function RequireAuth() { const { user, loading } = useAuth(); const location = useLocation(); if (loading) return <Spinner label="正在验证会话" />; return user ? <Outlet /> : <Navigate to="/login" replace state={{ from: location }} />; }
export function RequireAdmin() { const { user } = useAuth(); return user?.role === 'ADMIN' || user?.roles?.includes('MANAGEMENT') ? <Outlet /> : <Navigate to="/403" replace />; }


export function RequireAdminArea() {
  const { user } = useAuth();
  const managed = useManagedProjects();
  if (user?.role === 'ADMIN' || user?.roles?.includes('MANAGEMENT')) return <Outlet />;
  if (managed.isPending) return <Spinner label="正在加载管理权限" />;
  return managed.data?.items.length ? <Outlet /> : <Navigate to="/403" replace />;
}
