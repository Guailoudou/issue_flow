import { MessageSquare, Users } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import type { Issue } from '../../lib/types';
import { issuesPath } from '../../features/projects/projects';
import { formatDate } from '../../lib/format';
import { Avatar } from '../atoms/Avatar';
import { Badge } from '../atoms/Badge';
import { IssueStateBadge } from '../molecules/IssueStateBadge';
export function IssueListItem({ issue, project }: { issue: Issue; project?: string }) {
  const { search } = useLocation();
  return <article className="group border-b p-4 transition-colors last:border-b-0 hover:bg-brand-50/50"><div className="flex items-start gap-3"><IssueStateBadge status={issue.status} /><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><Link to={`/issues/${issue.id}`} state={{ issueListSearch: search }} className="font-semibold text-slate-950 hover:text-brand-700 hover:underline">{issue.title}</Link>{issue.project && !project && <Link to={issuesPath(issue.project.slug)} className="rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-700 hover:bg-brand-100">{issue.project.name}</Link>}{issue.isProductIssue && <Badge color="EA580C">产品 Issue</Badge>}</div><div className="mt-2 flex flex-wrap gap-1.5">{issue.labels.map((label) => <Link key={label.id} to={`${issuesPath(project)}${project ? '&' : '?'}label=${label.id}`} aria-label={`筛选标签 ${label.name}`} title={label.description}><Badge color={label.color} className="transition-opacity hover:opacity-75">{label.name}</Badge></Link>)}</div><p className="mt-2 text-xs text-slate-500">#{issue.id} 由 {issue.author.displayName} 创建 · 更新于 {formatDate(issue.updatedAt)}</p></div><div className="hidden shrink-0 items-center gap-4 text-xs text-slate-500 sm:flex">{issue.assignees.length > 0 && <span className="flex -space-x-1" aria-label={`${issue.assignees.length} 位负责人`}>{issue.assignees.slice(0, 3).map((user) => <Avatar key={user.id} name={user.displayName} src={user.avatarUrl} size="sm" />)}</span>}<span className="flex items-center gap-1" title="评论数"><MessageSquare className="size-4" />{issue.commentsCount ?? 0}</span>{issue.assignees.length > 3 && <span className="sr-only"><Users />更多负责人</span>}</div></div></article>;
}
