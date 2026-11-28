import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { api } from '../../lib/api';

export type Project = {
  id: number;
  name: string;
  slug: string;
  requireLoginToView: boolean;
  membersOnly: boolean;
  allowNonMemberSubmit: boolean;
  role?: string | null;
};

export const projectPath = (slug: string) => `/p/${encodeURIComponent(slug)}`;
export const projectApi = (slug: string) => `/projects/${encodeURIComponent(slug)}`;
export const issuesPath = (slug?: string) => slug ? `${projectPath(slug)}/issues` : '/issues';
export const issuesApi = (slug?: string) => slug ? `${projectApi(slug)}/issues` : '/issues';
export const canSubmitIssue = (project: Project) => project.role === 'ADMIN' || project.role === 'MEMBER'
  || (!project.membersOnly && project.role == null && project.allowNonMemberSubmit);

export type ProjectVisibility = 'public' | 'authenticated' | 'members';
export const visibilityOf = (project: Project): ProjectVisibility => project.membersOnly ? 'members' : project.requireLoginToView ? 'authenticated' : 'public';
export const visibilityFields = (value: FormDataEntryValue | null) => ({
  requireLoginToView: value !== 'public',
  membersOnly: value === 'members',
});

export function useVisibleProjects() {
  const { user, loading } = useAuth();
  return useQuery({
    queryKey: ['projects', user?.id],
    queryFn: () => api<{ items: Project[] }>('/projects'),
    enabled: !loading,
    retry: false,
  });
}
