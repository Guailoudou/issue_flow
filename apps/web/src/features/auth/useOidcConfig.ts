import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';

export function useOidcConfig() {
  return useQuery({
    queryKey: ['oidc-config'],
    queryFn: () => api<{ enabled: boolean; only: boolean; label: string }>('/auth/oidc/config'),
    retry: false,
    staleTime: 60_000,
  });
}
