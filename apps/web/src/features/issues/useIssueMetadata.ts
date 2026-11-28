import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import type { Label, Milestone, User } from '../../lib/types';
import { useAuth } from '../auth/AuthProvider';
import { projectApi } from '../projects/projects';

export function useIssueMetadata(slug?: string) {
  const { user, loading } = useAuth();
  const catalog = useQuery({
    queryKey: ['project', slug, 'catalog', user?.id],
    queryFn: () => api<{ users: User[]; labels: Label[]; milestones: Milestone[] }>(`${projectApi(slug!)}/catalog`),
    enabled: Boolean(slug) && !loading,
    retry: false,
  });
  const users = useQuery({ queryKey: ['users-active'], queryFn: async () => (await api<{ items: User[] }>('/users')).items.filter((item) => item.active), enabled: !slug });
  const labels = useQuery({ queryKey: ['labels'], queryFn: async () => (await api<{ items: Label[] }>('/labels')).items, enabled: !slug });
  const milestones = useQuery({ queryKey: ['milestones-open'], queryFn: async () => (await api<{ items: Milestone[] }>('/milestones')).items, enabled: !slug });

  return {
    users: (slug ? catalog.data?.users : users.data) ?? [],
    labels: (slug ? catalog.data?.labels : labels.data) ?? [],
    milestones: ((slug ? catalog.data?.milestones : milestones.data) ?? []).filter((item) => (item.state ?? item.status ?? 'OPEN') === 'OPEN'),
    loading: slug ? catalog.isPending : users.isPending || labels.isPending || milestones.isPending,
    error: slug ? catalog.error : users.error ?? labels.error ?? milestones.error,
  };
}
