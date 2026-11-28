import type { Prisma, PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { optionalAuthentication } from "./auth";
import { ApiError } from "./errors";

export const projectSelect = {
  id: true, slug: true, name: true, requireLoginToView: true, membersOnly: true, allowNonMemberSubmit: true,
} as const;
type ProjectInfo = Prisma.ProjectGetPayload<{ select: typeof projectSelect }>;
type ProjectWithMembership = ProjectInfo & { members: { role: string }[] };

export const selectProjectAccess = (userId: number | undefined) => ({
  ...projectSelect,
  members: { where: { userId: userId ?? 0 }, select: { role: true } },
});

export function projectView({ members, ...project }: ProjectWithMembership) {
  return { ...project, role: members[0]?.role ?? null };
}

export function visibleProjects(userId?: number): Prisma.ProjectWhereInput {
  return userId
    ? { OR: [{ membersOnly: false }, { members: { some: { userId } } }] }
    : { membersOnly: false, requireLoginToView: false };
}

export const visibleIssues = (userId?: number) => (userId
  ? { OR: [{ projectId: null }, { project: visibleProjects(userId) }] }
  : { project: visibleProjects() }) satisfies Prisma.IssueWhereInput;

export async function readProjectAccess(app: FastifyInstance, request: FastifyRequest, reply: FastifyReply, project: ProjectInfo | null) {
  reply.header("Cache-Control", "private, no-store");
  if (!project || project.requireLoginToView || project.membersOnly) {
    if (!request.currentUser) await app.authenticate(request, reply);
  } else {
    await optionalAuthentication(app, request, reply);
  }
}

export function requireProjectMembership(project: ProjectWithMembership | null) {
  if (project?.membersOnly && !project.members.length) throw new ApiError(404, "PROJECT_NOT_FOUND", "项目不存在");
}

export function canSubmitToProject(project: ProjectWithMembership) {
  const role = project.members[0]?.role;
  return role === "ADMIN" || role === "MEMBER" || (!project.membersOnly && !role && project.allowNonMemberSubmit);
}

export function requireProjectSubmission(project: ProjectWithMembership) {
  requireProjectMembership(project);
  if (!canSubmitToProject(project)) throw new ApiError(403, "FORBIDDEN", "没有在此项目发布内容的权限");
}

export async function projectForFilter(
  app: FastifyInstance, prisma: PrismaClient, request: FastifyRequest, reply: FastifyReply, slug?: string,
) {
  if (!slug) {
    await optionalAuthentication(app, request, reply);
    reply.header("Cache-Control", "private, no-store");
    return null;
  }
  const project = await prisma.project.findUnique({ where: { slug }, select: projectSelect });
  if (!project) throw new ApiError(404, "PROJECT_NOT_FOUND", "项目不存在");
  await readProjectAccess(app, request, reply, project);
  const userId = request.currentUser?.id;
  const member = userId ? await prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId: project.id, userId } }, select: { role: true },
  }) : null;
  const access = { ...project, members: member ? [member] : [] };
  requireProjectMembership(access);
  return access;
}

export async function requireIssueRead(
  app: FastifyInstance, prisma: PrismaClient, request: FastifyRequest, reply: FastifyReply, issueId: number,
) {
  const issue = await prisma.issue.findUnique({
    where: { id: issueId }, select: { projectId: true, authorId: true, project: { select: projectSelect } },
  });
  if (!issue) throw new ApiError(404, "ISSUE_NOT_FOUND", "Issue not found");
  await readProjectAccess(app, request, reply, issue.project);
  const visible = await prisma.issue.findUnique({
    where: { id: issueId, ...visibleIssues(request.currentUser?.id) },
    select: { projectId: true, authorId: true, project: { select: selectProjectAccess(request.currentUser?.id) } },
  });
  if (!visible) throw new ApiError(404, "ISSUE_NOT_FOUND", "Issue not found");
  return visible;
}

export async function managedProject(prisma: Pick<PrismaClient, "project">, slug: string, userId: number) {
  const project = await prisma.project.findUnique({ where: { slug }, select: selectProjectAccess(userId) });
  if (!project || project.members[0]?.role !== "ADMIN") throw new ApiError(404, "PROJECT_NOT_FOUND", "项目不存在或无管理权限");
  return project;
}

export async function adminProjectScope(app: FastifyInstance, prisma: PrismaClient, request: FastifyRequest, reply: FastifyReply) {
  const { project } = request.query as { project?: unknown };
  reply.header("Cache-Control", "private, no-store");
  if (project === undefined) {
    await app.requireAdmin(request, reply);
    return null;
  }
  if (typeof project !== "string") throw new ApiError(400, "INVALID_PROJECT", "项目筛选无效");
  await app.authenticate(request, reply);
  return managedProject(prisma, project, request.currentUser.id);
}
