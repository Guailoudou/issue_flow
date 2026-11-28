import { useQuery } from '@tanstack/react-query';
import { api, queryString } from '../../lib/api';
import type { Label, Milestone, User } from '../../lib/types';
import { useAuth } from '../auth/AuthProvider';

export function useIssueMetadata(project?: string, { unassigned = false, enabled = true } = {}) {
  const { user, loading } = useAuth();
  const query = useQuery({
    queryKey: ['issue-metadata', project, unassigned, user?.id],
    queryFn: () => api<{ users: User[]; labels: Label[]; milestones: Milestone[] }>(
      `/issues/metadata${queryString({ project, unassigned: unassigned || undefined })}`,
    ),
    enabled: enabled && !loading,
    retry: false,
  });
  return {
    users: query.data?.users ?? [],
    labels: query.data?.labels ?? [],
    milestones: (query.data?.milestones ?? []).filter((item) => (item.state ?? item.status ?? 'OPEN') === 'OPEN'),
    loading: enabled && query.isPending,
    error: query.error,
  };
}
