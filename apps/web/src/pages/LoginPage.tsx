import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LockKeyhole, UserRound } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { Alert } from '../components/atoms/Alert';
import { Button } from '../components/atoms/Button';
import { FormField } from '../components/atoms/FormField';
import { Spinner } from '../components/atoms/Spinner';
import { Input } from '../components/atoms/Input';
import { AuthPageLayout } from '../components/organisms/AuthPageLayout';
import { useOidcConfig } from '../features/auth/useOidcConfig';
import { useAuth } from '../features/auth/AuthProvider';
import { setSessionUser } from '../features/auth/sessionStorage';
import { api, jsonBody, queryString } from '../lib/api';
import type { User } from '../lib/types';

const schema = z.object({ username: z.string().min(1, '请输入用户名'), password: z.string().min(1, '请输入密码') });
type LoginValues = z.infer<typeof schema>;

export function resolveSafeRedirectTarget(from: unknown): string {
  let path = '';
  if (typeof from === 'string') {
    path = from;
  } else if (from && typeof from === 'object') {
    const loc = from as { pathname?: string; search?: string; hash?: string };
    const pathname = typeof loc.pathname === 'string' ? loc.pathname : '';
    const search = typeof loc.search === 'string' ? loc.search : '';
    const hash = typeof loc.hash === 'string' ? loc.hash : '';
    path = `${pathname}${search}${hash}`;
  }

  const trimmed = path.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || /[\\\u0000-\u0020\u007f]/.test(trimmed)) return '/projects';
  const normalized = new URL(trimmed, 'https://issueflow.invalid');
  if (normalized.pathname.startsWith('//') || normalized.pathname === '/login' || normalized.pathname.startsWith('/api/')) return '/projects';
  return normalized.pathname + normalized.search + normalized.hash;
}

export function LoginPage() {
  const { user, settings } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginValues>({ resolver: zodResolver(schema) });

  const params = new URLSearchParams(location.search);
  const target = resolveSafeRedirectTarget((location.state as { from?: unknown } | null)?.from ?? params.get('returnTo'));
  const oidcError = params.get('oidc_error');
  const oidc = useOidcConfig();

  const mutation = useMutation({
    mutationFn: async (values: LoginValues) =>
      (await api<{ user: User }>('/auth/login', { method: 'POST', ...jsonBody(values) })).user,
    onSuccess: (value) => {
      setSessionUser(queryClient, value);
      navigate(target, { replace: true });
    },
  });

  if (user) return <Navigate to={target} replace />;

  return (
    <AuthPageLayout
      platformName={settings.platformName}
      platformDescription={settings.description}
      title="欢迎回来"
      description="登录以继续处理 Issue"
      footer={oidc.data?.only || oidc.isPending ? undefined :
        <>
          还没有账号？{' '}
          <Link
            className="font-semibold text-brand-700 underline-offset-2 hover:underline focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600"
            to="/register"
          >
            使用邀请码注册
          </Link>
        </>
      }
    >
      {oidcError && <Alert message={oidcError === 'OIDC_ACCOUNT_NOT_LINKED'
        ? '此单点登录身份尚未绑定。请先使用账号和密码登录，然后在个人中心绑定。'
        : '单点登录未完成，请重试。'} />}
      {oidc.data?.enabled && <a href={`/api/auth/oidc/start${queryString({ returnTo: target })}`}
        className="mt-5 block rounded-lg border border-brand-600 px-4 py-2.5 text-center font-semibold text-brand-700 hover:bg-brand-50">
        {oidc.data.label}
      </a>}
      {oidc.isPending && <Spinner label="正在读取登录方式" />}
      {!oidc.isPending && !oidc.data?.only && <form onSubmit={handleSubmit((values) => mutation.mutate(values))} className="mt-7 space-y-5">
        {mutation.error && <Alert message={mutation.error.message} />}
        <FormField label="用户名" htmlFor="username" error={errors.username?.message}>
          <div className="relative">
            <UserRound className="absolute left-3 top-3.5 size-4 text-slate-400" aria-hidden="true" />
            <Input
              id="username"
              autoComplete="username"
              autoFocus
              className="pl-9"
              aria-invalid={!!errors.username}
              {...register('username')}
            />
          </div>
        </FormField>
        <FormField label="密码" htmlFor="password" error={errors.password?.message}>
          <div className="relative">
            <LockKeyhole className="absolute left-3 top-3.5 size-4 text-slate-400" aria-hidden="true" />
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              className="pl-9"
              aria-invalid={!!errors.password}
              {...register('password')}
            />
          </div>
        </FormField>
        <Button type="submit" loading={mutation.isPending} className="w-full">
          登录
        </Button>
      </form>}
    </AuthPageLayout>
  );
}
