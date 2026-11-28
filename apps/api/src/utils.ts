import type { Notification, Prisma, PrismaClient } from "@prisma/client";
import { isAdmin, type UserWithRoles } from "./auth";
import { ApiError } from "./errors";
import { selectProjectAccess, visibleIssues } from "./projectAccess";
export { visibleIssues } from "./projectAccess";
export { hasRole, isAdmin } from "./auth";
import type { RealtimeHub } from "./realtime/hub";

export const publicUser = ({ passwordHash: _, businessRoles = [], ...user }: UserWithRoles) => ({ ...user, roles: businessRoles.map(({ role }) => role) });
export const parseId = (value: unknown) => {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new ApiError(400, "VALIDATION_ERROR", "Invalid numeric identifier");
  return id;
};

export const visibleNotifications = (userId: number): Prisma.NotificationWhereInput => ({
  userId, OR: [{ issueId: null }, { issue: visibleIssues(userId) }],
});

export async function visibleIssueRecipients(prisma: Pick<Prisma.TransactionClient, "issue" | "projectMember">, issueId: number, ids: number[]) {
  const issue = await prisma.issue.findUnique({ where: { id: issueId }, select: { project: { select: { id: true, membersOnly: true } } } });
  if (!issue?.project?.membersOnly) return ids;
  return (await prisma.projectMember.findMany({ where: { projectId: issue.project.id, userId: { in: ids } }, select: { userId: true } })).map(({ userId }) => userId);
}

export function issuePermissions(
  issue: { authorId: number; assignees: { userId: number }[]; project: { members: { role: string }[] } | null },
  user: UserWithRoles | undefined,
) {
  if (!user) return { canEdit: false, canTransition: false, canManageRelations: false };
  const assigned = issue.assignees.some((item) => item.userId === user.id);
  const role = issue.project?.members[0]?.role;
  const author = issue.authorId === user.id;
  const canEdit = issue.project ? role === "ADMIN" || (role !== "VIEWER" && author) : isAdmin(user) || author;
  const canTransition = canEdit || (role !== "VIEWER" && assigned);
  return { canEdit, canTransition, canManageRelations: issue.project ? canEdit : canTransition };
}

export async function issueAccess(prisma: PrismaClient, issueId: number, user: UserWithRoles, mode: "edit" | "manage" | "transition") {
  const issue = await prisma.issue.findUnique({
    where: { id: issueId, ...visibleIssues(user.id) }, include: { assignees: true, project: { select: selectProjectAccess(user.id) } },
  });
  if (!issue) throw new ApiError(404, "ISSUE_NOT_FOUND", "Issue not found");
  const { canEdit, canTransition, canManageRelations } = issuePermissions(issue, user);
  if (!(mode === "edit" ? canEdit : mode === "transition" ? canTransition : canManageRelations)) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to modify this issue");
  }
  return issue;
}

export const issueRelationDiff = (oldIds: number[], nextIds: number[]) => ({
  added: nextIds.filter((id) => !oldIds.includes(id)),
  removed: oldIds.filter((id) => !nextIds.includes(id)),
});

export const timelineData = (data: unknown) => JSON.stringify(data);

export async function notifyIssue(
  prisma: Pick<Prisma.TransactionClient, "subscription" | "notification" | "issue" | "projectMember">,
  issueId: number,
  actorId: number,
  type: string,
  message: string,
  extraUserIds: number[] = [],
  extraType = type,
  extraMessage = message,
) {
  const subscriptions = await prisma.subscription.findMany({ where: { issueId }, select: { userId: true } });
  const recipients = new Map<number, { type: string; message: string }>();
  for (const { userId } of subscriptions) if (userId !== actorId) recipients.set(userId, { type, message });
  for (const userId of extraUserIds) if (userId !== actorId) recipients.set(userId, { type: extraType, message: extraMessage });
  if (!recipients.size) return [];
  const notifications: Notification[] = [];
  for (const userId of await visibleIssueRecipients(prisma, issueId, [...recipients.keys()])) {
    notifications.push(await prisma.notification.create({ data: { userId, issueId, ...recipients.get(userId)! } }));
  }
  return notifications;
}

export function publishNotifications(realtime: RealtimeHub, notifications: Notification[]) {
  if (!notifications.length) return;
  for (const notification of notifications) realtime.publish([notification.userId], {
    type: "notification.created",
    notification: {
      id: notification.id,
      issueId: notification.issueId,
      type: notification.type,
      message: notification.message,
      readAt: notification.readAt?.toISOString() ?? null,
      createdAt: notification.createdAt.toISOString(),
    },
  });
}

export async function issueRelatedUserIds(prisma: PrismaClient, issueId: number, additional: number[] = []) {
  const [subscriptions, assignees] = await Promise.all([
    prisma.subscription.findMany({ where: { issueId }, select: { userId: true } }),
    prisma.issueAssignee.findMany({ where: { issueId }, select: { userId: true } }),
  ]);
  return visibleIssueRecipients(prisma, issueId, [...new Set([...subscriptions.map(({ userId }) => userId), ...assignees.map(({ userId }) => userId), ...additional])]);
}

export async function mentionIds(prisma: PrismaClient, body: string) {
  const names = [...new Set([...body.matchAll(/(^|\s)@([a-zA-Z0-9_-]+)/g)].map((match) => match[2]).filter((name): name is string => Boolean(name)))];
  if (!names.length) return [];
  return (await prisma.user.findMany({ where: { username: { in: names }, active: true }, select: { id: true } })).map((user) => user.id);
}
