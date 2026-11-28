import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { api, queryString } from '../../lib/api';

export type Project = {
  id: number;
  name: string;
  slug: string;
  requireLoginToView: boolean;
  membersOnly: boolean;
  allowNonMemberSubmit: boolean;
  role?: string | null;
};

export const issuesPath = (project?: string) => `/issues${queryString({ project })}`;
export const newIssuePath = (project?: string) => `/issues/new${queryString({ project })}`;
export const canSubmitIssue = (project: Project) => project.role === 'ADMIN' || project.role === 'MEMBER'
  || (!project.membersOnly && project.role == null && project.allowNonMemberSubmit);

export type ProjectVisibility = 'public' | 'authenticated' | 'members';
export const visibilityNames: Record<ProjectVisibility, string> = {
  public: '公开', authenticated: '登录可见', members: '仅项目成员',
};
export const visibilityOf = (project: Project): ProjectVisibility => project.membersOnly ? 'members' : project.requireLoginToView ? 'authenticated' : 'public';
export const visibilityFields = (value: FormDataEntryValue | null) => ({
  requireLoginToView: value !== 'public',
  membersOnly: value === 'members',
});

async function loadProjects(path: string) {
  const result = await api<{ items: Project[] }>(path);
  if (!Array.isArray(result?.items)) throw new Error('项目列表格式错误');
  return result;
}

export function useVisibleProjects() {
  const { user, loading } = useAuth();
  return useQuery({
    queryKey: ['projects', user?.id],
    queryFn: () => loadProjects('/projects'),
    enabled: !loading,
    retry: false,
  });
}

export function useManagedProjects() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['admin-projects', user?.id],
    queryFn: () => loadProjects('/admin/projects'),
    enabled: Boolean(user),
    retry: false,
  });
}
