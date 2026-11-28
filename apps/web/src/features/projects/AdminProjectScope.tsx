import { Fragment, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Alert } from '../../components/atoms/Alert';
import { FormField } from '../../components/atoms/FormField';
import { Select } from '../../components/atoms/Select';
import { Spinner } from '../../components/atoms/Spinner';
import { useAuth } from '../auth/AuthProvider';
import { useManagedProjects, type Project } from './projects';

export function AdminProjectScope({ children, backup = false }: { children: (project?: Project) => ReactNode; backup?: boolean }) {
  const { user } = useAuth();
  const managed = useManagedProjects();
  const [params, setParams] = useSearchParams();
  if (managed.isPending) return <Spinner label="正在加载项目" />;
  if (managed.error) return <Alert message={managed.error.message} />;

  const items = managed.data.items.filter((project) => project.role === 'ADMIN');
  const platformAdmin = user?.role === 'ADMIN' || user?.roles?.includes('MANAGEMENT');
  const allowPlatform = platformAdmin && (!backup || !managed.data.items.length);
  const requested = params.get('project');
  const project = items.find((item) => item.slug === requested) ?? (!allowPlatform && !requested ? items[0] : undefined);
  if (requested && !project) return <div className="space-y-3">
    <Alert message="当前账号无法管理所选项目。" />
    <button type="button" className="text-sm text-brand-700 underline" onClick={() => setParams({}, { replace: true })}>重新选择范围</button>
  </div>;
  if (!project && !allowPlatform) return <Alert message="当前账号没有可管理的项目。" />;

  return <>
    {items.length > 0 && <div className="mb-4 max-w-xs">
      <FormField label="管理范围" htmlFor="admin-project-scope">
        <Select id="admin-project-scope" value={project?.slug ?? ''} onChange={(event) => {
          const value = event.target.value;
          setParams(value ? { project: value } : {});
        }}>
          {allowPlatform && <option value="">平台范围</option>}
          {items.map((item) => <option key={item.id} value={item.slug}>{item.name}</option>)}
        </Select>
      </FormField>
    </div>}
    <Fragment key={project?.slug ?? ''}>{children(project)}</Fragment>
  </>;
}
