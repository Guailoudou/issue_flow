import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Alert } from '../components/atoms/Alert';
import { FormField } from '../components/atoms/FormField';
import { Select } from '../components/atoms/Select';
import { Spinner } from '../components/atoms/Spinner';
import { PageHeader } from '../components/molecules/PageHeader';
import { IssueForm, type IssueFormValues } from '../components/organisms/IssueForm';
import { canSubmitIssue, useVisibleProjects } from '../features/projects/projects';
import { useIssueMetadata } from '../features/issues/useIssueMetadata';
import { api, jsonBody, queryString } from '../lib/api';
import type { Issue, IssueAttachment } from '../lib/types';
import { removePendingImage, replacePendingImage, stripPendingImages } from '../lib/markdownImages';

async function createIssueWithAttachments(values: IssueFormValues, project: string) {
  const { attachments, ...fields } = values;
  let issue = await api<Issue>('/issues', { method: 'POST', ...jsonBody({ ...fields, project, body: stripPendingImages(fields.body), milestoneId: fields.milestoneId || null }) });
  const issueEndpoint = `/issues/${issue.id}`;
  const failed: string[] = [];
  let finalBody = fields.body;
  for (const attachment of attachments) {
    const body = new FormData();
    body.append('file', attachment);
    try {
      const uploaded = await api<IssueAttachment>(`${issueEndpoint}/attachments`, { method: 'POST', body });
      finalBody = replacePendingImage(finalBody, attachment, uploaded.url);
    } catch {
      failed.push(attachment.name);
      finalBody = removePendingImage(finalBody, attachment);
    }
  }
  if (finalBody !== issue.body) {
    try { issue = await api<Issue>(issueEndpoint, { method: 'PATCH', ...jsonBody({ body: finalBody, updatedAt: issue.updatedAt }) }); }
    catch { failed.push('Markdown 图片引用'); }
  }
  return { issue, failed };
}

export function NewIssuePage() {
  const [params, setParams] = useSearchParams();
  const projects = useVisibleProjects();
  const submitProjects = projects.data?.items.filter(canSubmitIssue) ?? [];
  const project = submitProjects.find((item) => item.slug === params.get('project'));
  const meta = useIssueMetadata(project?.slug, { enabled: Boolean(project) });
  const navigate = useNavigate();
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: ({ values, slug }: { values: IssueFormValues; slug: string }) => createIssueWithAttachments(values, slug),
    onSuccess: ({ issue, failed }, { slug }) => {
      void client.invalidateQueries({ queryKey: ['issues'] });
      navigate(`/issues/${issue.id}`, { state: {
        issueListSearch: queryString({ project: slug }),
        ...(failed.length ? { attachmentWarning: `Issue 已创建，但以下内容处理失败：${failed.join('、')}` } : {}),
      } });
    },
  });
  const projectControl = <FormField label="所属项目" htmlFor="issue-project" required>
    <Select id="issue-project" required disabled={mutation.isPending} value={project?.slug ?? ''}
      onChange={(event) => setParams(event.target.value ? { project: event.target.value } : {}, { replace: true })}>
      <option value="">选择项目</option>
      {submitProjects.map((item) => <option key={item.id} value={item.slug}>{item.name}</option>)}
    </Select>
  </FormField>;

  return <div className="page-container">
    <PageHeader title="新建 Issue" />
    {projects.isPending ? <Spinner label="正在加载项目" />
      : projects.error ? <Alert message={projects.error.message} />
      : !submitProjects.length ? <Alert message="当前账号没有可提交 Issue 的项目。" />
      : <IssueForm projectControl={projectControl} project={project?.slug} users={meta.users} labels={meta.labels} milestones={meta.milestones}
        loading={mutation.isPending} submitDisabled={!project || meta.loading || Boolean(meta.error)}
        error={mutation.error?.message ?? meta.error?.message}
        onSubmit={(values) => { if (project) mutation.mutate({ values, slug: project.slug }); }} />}
  </div>;
}
