import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createIssueSchema, issueQuerySchema, labelSchema, milestoneSchema, subscriptionSchema, updateIssueSchema } from "@issueflow/shared";
import { z } from "zod";
import { optionalAuthentication } from "../auth";
import { ApiError } from "../errors";
import { issueRelatedUserIds, issueRelationDiff, mentionIds, notifyIssue, parseId, publishNotifications, timelineData } from "../utils";
import { yunxiaoRoutes, type YunxiaoRouteOptions } from "../integrations/yunxiao/routes";
import { commitActionRoutes } from "./admin";
import { projectBackupRoutes } from "./projectBackup";
import { exportRoutes } from "./export";
import { attachmentRoutes, type AttachmentRouteOptions } from "./attachments";

const projectSettings = z.object({
  name: z.string().trim().min(1).max(100),
  requireLoginToView: z.boolean(),
  membersOnly: z.boolean(),
  allowNonMemberSubmit: z.boolean(),
});
const newProject = projectSettings.pick({ name: true, requireLoginToView: true, membersOnly: true }).partial({ requireLoginToView: true, membersOnly: true }).extend({
  slug: z.string().min(1).max(50).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
});
const projectSelect = {
  id: true, slug: true, name: true, requireLoginToView: true, membersOnly: true, allowNonMemberSubmit: true,
} as const;
const ownerSelect = { id: true, username: true, displayName: true, active: true, businessRoles: { select: { role: true } } } as const;
const authorSelect = { id: true, displayName: true } as const;
const issueSelect = {
  id: true, number: true, isProductIssue: true, title: true, body: true, state: true, createdAt: true, updatedAt: true, closedAt: true,
  author: { select: authorSelect },
  labels: { select: { label: true } },
  milestone: true,
  assignees: { select: { ownerType: true, user: { select: authorSelect } } },
  _count: { select: { comments: { where: { deletedAt: null } } } },
} as const;
const issueEdit = updateIssueSchema.strict().refine(({ updatedAt: _, ...fields }) => Object.values(fields).some((value) => value !== undefined));
const commentInput = z.object({ body: z.string().trim().min(1).max(20_000) }).strict();
type ProjectParams = { slug: string; number: string };

export async function projectRoutes(app: FastifyInstance, prisma: PrismaClient, attachments?: AttachmentRouteOptions, yunxiao?: YunxiaoRouteOptions) {
  async function context(request: FastifyRequest, reply: FastifyReply, access: "read" | "write" | "admin") {
    const { slug } = request.params as ProjectParams;
    const project = await prisma.project.findUnique({ where: { slug }, select: projectSelect });
    if (!project) throw new ApiError(404, "PROJECT_NOT_FOUND", "项目不存在");
    reply.header("Cache-Control", "private, no-store");

    if (access !== "read" || project.requireLoginToView || project.membersOnly) await app.authenticate(request, reply);
    else await optionalAuthentication(app, request, reply);

    const userId = request.currentUser?.id;
    const member = userId === undefined ? null : await prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId: project.id, userId } },
    });
    if (project.membersOnly && !member) throw new ApiError(404, "PROJECT_NOT_FOUND", "项目不存在");
    if (access === "admin" && member?.role !== "ADMIN") throw new ApiError(403, "FORBIDDEN", "需要项目管理员权限");
    return { project, role: member?.role ?? null };
  }

  function requireSubmit(role: string | null, allowNonMember: boolean) {
    if (role === "ADMIN" || role === "MEMBER" || (role === null && allowNonMember)) return;
    throw new ApiError(403, "FORBIDDEN", "没有在此项目发布内容的权限");
  }

  async function findIssue(projectId: number, rawNumber: string) {
    const issue = await prisma.issue.findUnique({
      where: { projectId_number: { projectId, number: parseId(rawNumber) } },
      select: { id: true, authorId: true, state: true },
    });
    if (!issue) throw new ApiError(404, "ISSUE_NOT_FOUND", "Issue 不存在");
    return issue;
  }

  app.get("/projects/:slug/catalog", async (request, reply) => {
    const { project, role } = await context(request, reply, "read");
    const [labels, milestones] = await prisma.$transaction([
      prisma.label.findMany({ where: { projectId: project.id }, orderBy: { name: "asc" } }),
      prisma.milestone.findMany({ where: { projectId: project.id }, orderBy: { title: "asc" } }),
    ]);
    const users = role === "ADMIN" || role === "MEMBER" ? await prisma.user.findMany({
      where: { active: true, projectMemberships: { some: { projectId: project.id, role: { not: "VIEWER" } } } },
      select: ownerSelect, orderBy: { displayName: "asc" },
    }) : [];
    return { labels, milestones, users: users.map(({ businessRoles, ...user }) => ({ ...user, roles: businessRoles.map(({ role }) => role) })) };
  });

  app.post("/projects/:slug/labels", async (request, reply) => {
    const { project } = await context(request, reply, "admin");
    const label = await prisma.label.create({ data: { ...labelSchema.parse(request.body), projectId: project.id } });
    return reply.code(201).send(label);
  });

  app.patch("/projects/:slug/labels/:id", async (request, reply) => {
    const { project } = await context(request, reply, "admin");
    const id = parseId((request.params as { id: string }).id);
    return prisma.label.update({ where: { id, projectId: project.id }, data: labelSchema.parse(request.body) });
  });

  app.delete("/projects/:slug/labels/:id", async (request, reply) => {
    const { project } = await context(request, reply, "admin");
    const id = parseId((request.params as { id: string }).id);
    await prisma.label.delete({ where: { id, projectId: project.id } });
    return reply.code(204).send();
  });

  function milestoneInput(body: unknown) {
    const input = milestoneSchema.parse(body);
    return { ...input, dueDate: input.dueDate ? new Date(input.dueDate) : null };
  }

  app.post("/projects/:slug/milestones", async (request, reply) => {
    const { project } = await context(request, reply, "admin");
    const milestone = await prisma.milestone.create({ data: { ...milestoneInput(request.body), projectId: project.id } });
    return reply.code(201).send(milestone);
  });

  app.patch("/projects/:slug/milestones/:id", async (request, reply) => {
    const { project } = await context(request, reply, "admin");
    const id = parseId((request.params as { id: string }).id);
    return prisma.milestone.update({ where: { id, projectId: project.id }, data: milestoneInput(request.body) });
  });

  app.delete("/projects/:slug/milestones/:id", async (request, reply) => {
    const { project } = await context(request, reply, "admin");
    const id = parseId((request.params as { id: string }).id);
    await prisma.milestone.delete({ where: { id, projectId: project.id } });
    return reply.code(204).send();
  });

  async function validateOwners(tx: Prisma.TransactionClient, projectId: number, ids: number[], role: string) {
    if (ids.length && await tx.user.count({ where: { id: { in: ids }, active: true,
      projectMemberships: { some: { projectId, role: { not: "VIEWER" } } }, businessRoles: { some: { role } },
    } }) !== ids.length) throw new ApiError(400, "INVALID_ASSIGNEE", "负责人必须是此项目具有相应业务角色的成员");
  }

  async function validateCatalog(tx: Pick<PrismaClient, "label" | "milestone">, projectId: number, labelIds: number[] | undefined, milestoneId: number | null | undefined) {
    if (labelIds?.length && await tx.label.count({ where: { projectId, id: { in: labelIds } } }) !== labelIds.length) {
      throw new ApiError(400, "INVALID_LABEL", "标签不属于此项目");
    }
    if (milestoneId && !await tx.milestone.findUnique({ where: { id: milestoneId, projectId }, select: { id: true } })) {
      throw new ApiError(400, "INVALID_MILESTONE", "里程碑不属于此项目");
    }
  }

  const orderBy = [{ name: "asc" }, { slug: "asc" }] satisfies Prisma.ProjectOrderByWithRelationInput[];
  app.get("/projects", async (request, reply) => {
    await optionalAuthentication(app, request, reply);
    reply.header("Cache-Control", "private, no-store");
    const userId = request.currentUser?.id;
    return {
      items: await prisma.project.findMany({
        where: userId ? { OR: [{ membersOnly: false }, { members: { some: { userId } } }] }
          : { membersOnly: false, requireLoginToView: false },
        select: projectSelect, orderBy,
      }),
    };
  });

  function requirePlatformAdmin(request: FastifyRequest) {
    if (request.currentUser.role !== "ADMIN") throw new ApiError(403, "FORBIDDEN", "需要平台管理员权限");
  }

  app.get("/admin/projects", { preHandler: app.authenticate }, async (request, reply) => {
    requirePlatformAdmin(request);
    reply.header("Cache-Control", "private, no-store");
    const projects = await prisma.project.findMany({
      select: { ...projectSelect, members: { where: { userId: request.currentUser.id }, select: { role: true } } }, orderBy,
    });
    return { items: projects.map(({ members, ...project }) => ({ ...project, role: members[0]?.role ?? null })) };
  });

  app.patch<{ Params: ProjectParams }>("/admin/projects/:slug", { preHandler: app.authenticate }, async (request) => {
    requirePlatformAdmin(request);
    const data = projectSettings.pick({ requireLoginToView: true, membersOnly: true }).parse(request.body);
    return prisma.project.update({ where: { slug: request.params.slug }, data, select: projectSelect });
  });

  app.post("/projects", { preHandler: app.authenticate }, async (request, reply) => {
    requirePlatformAdmin(request);
    const input = newProject.parse(request.body);
    const project = await prisma.project.create({
      data: {
        name: input.name, slug: input.slug, requireLoginToView: input.requireLoginToView ?? false, membersOnly: input.membersOnly ?? false,
        members: { create: { userId: request.currentUser.id, role: "ADMIN" } },
        commitActions: { create: [
          { name: "开启 Issue", keyword: "o", state: "OPEN", isSystem: true },
          { name: "关闭 Issue", keyword: "c", state: "CLOSED", isSystem: true },
        ] },
      },
      select: projectSelect,
    });
    return reply.code(201).send(project);
  });

  app.get<{ Params: ProjectParams }>("/projects/:slug", async (request, reply) => {
    const { project, role } = await context(request, reply, "read");
    return { ...project, role };
  });

  app.patch<{ Params: ProjectParams }>("/projects/:slug", async (request, reply) => {
    const { project } = await context(request, reply, "admin");
    const { name, requireLoginToView, membersOnly, allowNonMemberSubmit } = projectSettings.partial().strict().parse(request.body);
    if (requireLoginToView !== undefined || membersOnly !== undefined) requirePlatformAdmin(request);
    return prisma.project.update({
      where: { id: project.id },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(requireLoginToView !== undefined ? { requireLoginToView } : {}),
        ...(membersOnly !== undefined ? { membersOnly } : {}),
        ...(allowNonMemberSubmit !== undefined ? { allowNonMemberSubmit } : {}),
      },
      select: projectSelect,
    });
  });

  app.put<{ Params: ProjectParams }>("/projects/:slug/members", async (request, reply) => {
    const { project } = await context(request, reply, "admin");
    const { username, role } = z.object({
      username: z.string().trim().min(1).max(100),
      role: z.enum(["ADMIN", "MEMBER", "VIEWER"]),
    }).parse(request.body);
    const user = await prisma.user.findUnique({ where: { username, active: true }, select: authorSelect });
    if (!user) throw new ApiError(404, "USER_NOT_FOUND", "找不到该账号");
    if (user.id === request.currentUser.id && role !== "ADMIN") throw new ApiError(409, "PROJECT_ADMIN_REQUIRED", "不能降级自己的项目管理员权限");
    const key = { projectId: project.id, userId: user.id };
    await prisma.projectMember.upsert({ where: { projectId_userId: key }, create: { ...key, role }, update: { role } });
    return { user, role };
  });

  app.get<{ Params: ProjectParams }>("/projects/:slug/issues", async (request, reply) => {
    const { project, role } = await context(request, reply, "read");
    const { q, state, labelId, labelIds, authorId, assigneeId, milestoneId, page, pageSize = 20, sort, order } = issueQuerySchema.parse(request.query);
    const where = {
      projectId: project.id, ...(state ? { state } : {}),
      ...(labelIds?.length ? { AND: labelIds.map((id) => ({ labels: { some: { labelId: id } } })) } : labelId ? { labels: { some: { labelId } } } : {}),
      ...(authorId ? { authorId } : {}),
      ...(assigneeId ? { assignees: { some: { userId: assigneeId } } } : {}),
      ...(milestoneId ? { milestoneId } : {}),
      ...(q ? { OR: [{ title: { contains: q } }, { body: { contains: q } }] } : {}),
    };
    const [items, total] = await prisma.$transaction([
      prisma.issue.findMany({ where, select: issueSelect, orderBy: [{ [sort]: order }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
      prisma.issue.count({ where }),
    ]);
    return { project: { ...project, role }, items, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } };
  });

  app.get<{ Params: ProjectParams }>("/projects/:slug/issues/:number", async (request, reply) => {
    const { project, role } = await context(request, reply, "read");
    const issue = await prisma.issue.findUnique({
      where: { projectId_number: { projectId: project.id, number: parseId(request.params.number) } },
      select: {
        ...issueSelect,
        timeline: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, type: true, data: true, createdAt: true, actor: { select: authorSelect } } },
        codeReferences: { select: { id: true, title: true, url: true, type: true, status: true } },
        comments: { where: { deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: {
          id: true, body: true, createdAt: true, author: { select: authorSelect },
        } },
      },
    });
    if (!issue) throw new ApiError(404, "ISSUE_NOT_FOUND", "Issue 不存在");
    const userId = request.currentUser?.id;
    const issueId = issue.id;
    const subscribed = Boolean(userId && await prisma.subscription.findUnique({ where: { issueId_userId: { issueId, userId } }, select: { userId: true } }));
    const canEdit = role === "ADMIN" || (role !== "VIEWER" && issue.author.id === request.currentUser?.id);
    const canTransition = canEdit || (role !== "VIEWER" && issue.assignees.some((item) => item.user.id === userId));
    return { project: { ...project, role }, issue: { ...issue, timeline: issue.timeline.map((event) => ({ ...event, data: JSON.parse(event.data) })) }, canEdit, canTransition, subscribed };
  });

  app.post<{ Params: ProjectParams }>("/projects/:slug/issues", async (request, reply) => {
    const { project, role } = await context(request, reply, "write");
    requireSubmit(role, project.allowNonMemberSubmit);
    const { labelIds: inputLabels, milestoneId, productOwnerIds, developerOwnerIds, assigneeIds, title, body } = createIssueSchema.strict().parse(request.body);
    const product = [...new Set(productOwnerIds ?? [])];
    const developers = [...new Set(developerOwnerIds ?? assigneeIds ?? [])];
    const assignments = [...product.map((userId) => ({ userId, ownerType: "PRODUCT" })), ...developers.map((userId) => ({ userId, ownerType: "DEVELOPMENT" }))];
    if (role === null && assignments.length) throw new ApiError(403, "FORBIDDEN", "只有项目成员可以分派负责人");
    const labelIds = [...new Set(inputLabels ?? [])];
    const authorId = request.currentUser.id;
    const { issue, notifications } = await prisma.$transaction(async (tx) => {
      const { nextIssueNumber } = await tx.project.update({
        where: { id: project.id }, data: { nextIssueNumber: { increment: 1 } }, select: { nextIssueNumber: true },
      });
      await validateCatalog(tx, project.id, labelIds, milestoneId);
      await validateOwners(tx, project.id, product, "PRODUCT");
      await validateOwners(tx, project.id, developers, "DEVELOPMENT");
      const issue = await tx.issue.create({
        data: { title, body, isProductIssue: request.currentUser.businessRoles.some(({ role }) => role === "PRODUCT"), projectId: project.id, number: nextIssueNumber - 1, authorId, milestoneId: milestoneId ?? null,
          labels: { create: labelIds.map((labelId) => ({ labelId })) },
          assignees: { create: assignments },
          subscriptions: { create: [...new Set([authorId, ...product, ...developers])].map((userId) => ({ userId })) },
          timeline: { create: { actorId: authorId, type: "ISSUE_CREATED", data: timelineData({ title }) } } },
        select: issueSelect,
      });
      const notifications = await notifyIssue(tx, issue.id, authorId, "ASSIGNED", `${project.name} #${issue.number} 已分配给你`);
      return { issue, notifications };
    });
    publishNotifications(app.realtime, notifications);
    await publishChange(issue.id, issue.updatedAt, authorId);
    return reply.code(201).send(issue);
  });

  app.patch<{ Params: ProjectParams }>("/projects/:slug/issues/:number", async (request, reply) => {
    const { project, role } = await context(request, reply, "write");
    const { id, authorId, state: previousState } = await findIssue(project.id, request.params.number);
    const input = issueEdit.parse(request.body);
    const { updatedAt, title, body, state, labelIds: inputLabels, milestoneId, productOwnerIds, developerOwnerIds, assigneeIds } = input;
    const canEdit = role === "ADMIN" || (role !== "VIEWER" && authorId === request.currentUser.id);
    if (!canEdit) {
      const stateOnly = state !== undefined && Object.keys(input).every((key) => key === "state" || key === "updatedAt");
      const assigned = role !== "VIEWER" && stateOnly && await prisma.issueAssignee.findFirst({ where: { issueId: id, userId: request.currentUser.id }, select: { issueId: true } });
      if (!assigned) throw new ApiError(403, "FORBIDDEN", "没有编辑该 Issue 的权限");
    }
    if (role === null && (productOwnerIds?.length || developerOwnerIds?.length || assigneeIds?.length)) {
      throw new ApiError(403, "FORBIDDEN", "只有项目成员可以分派负责人");
    }
    const labelIds = inputLabels && [...new Set(inputLabels)];
    const stateChanged = state !== undefined && state !== previousState;
    const previousUpdate = new Date(updatedAt);
    const { issue, notifications, previousOwners } = await prisma.$transaction(async (tx) => {
      const old = await tx.issue.findUniqueOrThrow({
        where: { id }, select: { title: true, body: true, milestoneId: true, assignees: { select: { userId: true, ownerType: true } }, labels: { select: { labelId: true } } },
      });
      await validateCatalog(tx, project.id, labelIds, milestoneId);
      const result = await tx.issue.updateMany({
        where: { id, projectId: project.id, updatedAt: previousUpdate },
        data: {
          ...(title !== undefined ? { title } : {}),
          ...(body !== undefined ? { body } : {}),
          ...(milestoneId !== undefined ? { milestoneId } : {}),
          updatedAt: new Date(Math.max(Date.now(), previousUpdate.getTime() + 1)),
          ...(stateChanged ? { state, closedAt: state === "CLOSED" ? new Date() : null } : {}),
        },
      });
      if (!result.count) throw new ApiError(409, "ISSUE_CONFLICT", "Issue 已更新，请刷新后重试");
      const events: { type: string; data: unknown }[] = [];
      const ownerChanges: Record<string, ReturnType<typeof issueRelationDiff>> = {};
      for (const [ownerType, ids] of [["PRODUCT", productOwnerIds], ["DEVELOPMENT", developerOwnerIds ?? assigneeIds]] as const) {
        if (!ids) continue;
        const userIds = [...new Set(ids)];
        const change = issueRelationDiff(old.assignees.filter((item) => item.ownerType === ownerType).map((item) => item.userId), userIds);
        if (!change.added.length && !change.removed.length) continue;
        ownerChanges[ownerType === "PRODUCT" ? "product" : "development"] = change;
        await validateOwners(tx, project.id, userIds, ownerType);
        await tx.issueAssignee.deleteMany({ where: { issueId: id, ownerType } });
        await tx.issueAssignee.createMany({ data: userIds.map((userId) => ({ issueId: id, userId, ownerType })) });
      }
      if (Object.keys(ownerChanges).length) events.push({ type: "ASSIGNEES_CHANGED", data: ownerChanges });
      if (labelIds) {
        const change = issueRelationDiff(old.labels.map(({ labelId }) => labelId), labelIds);
        if (change.added.length || change.removed.length) events.push({ type: "LABELS_CHANGED", data: change });
        await tx.issueLabel.deleteMany({ where: { issueId: id } });
        await tx.issueLabel.createMany({ data: labelIds.map((labelId) => ({ issueId: id, labelId })) });
      }
      if (stateChanged) events.push({ type: state === "CLOSED" ? "ISSUE_CLOSED" : "ISSUE_REOPENED", data: { from: previousState, to: state } });
      const titleChanged = title !== undefined && title !== old.title;
      const bodyChanged = body !== undefined && body !== old.body;
      if (titleChanged || bodyChanged) events.push({ type: "ISSUE_EDITED", data: { ...(titleChanged ? { title: { from: old.title, to: title } } : {}), bodyChanged } });
      if (milestoneId !== undefined && milestoneId !== old.milestoneId) {
        events.push({ type: "MILESTONE_CHANGED", data: { from: old.milestoneId, to: milestoneId } });
      }
      if (events.length) await tx.timelineEvent.createMany({ data: events.map((event) => ({
        issueId: id, actorId: request.currentUser.id, type: event.type, data: timelineData(event.data),
      })) });
      const newOwners = [...new Set(Object.values(ownerChanges).flatMap((change) => change.added))];
      for (const userId of newOwners) {
        await tx.subscription.upsert({ where: { issueId_userId: { issueId: id, userId } }, update: {}, create: { issueId: id, userId } });
      }
      const issue = await tx.issue.findUniqueOrThrow({ where: { id }, select: issueSelect });
      const notifications = await notifyIssue(tx, id, request.currentUser.id, stateChanged ? "STATE_CHANGED" : newOwners.length ? "ASSIGNEES_CHANGED" : "ISSUE_UPDATED",
        `${project.name} #${issue.number} 已更新`, newOwners, "ASSIGNED", `${project.name} #${issue.number} 已分配给你`);
      return { issue, notifications, previousOwners: old.assignees.map(({ userId }) => userId) };
    });
    publishNotifications(app.realtime, notifications);
    await publishChange(id, issue.updatedAt, request.currentUser.id, previousOwners);
    return { ...issue, id };
  });

  app.post<{ Params: ProjectParams }>("/projects/:slug/issues/:number/comments", async (request, reply) => {
    const { project, role } = await context(request, reply, "write");
    requireSubmit(role, project.allowNonMemberSubmit);
    const { id } = await findIssue(project.id, request.params.number);
    const { body } = commentInput.parse(request.body);
    const mentions = await mentionIds(prisma, body);
    const recipients = mentions.length ? await prisma.projectMember.findMany({
      where: { projectId: project.id, userId: { in: mentions } }, select: { userId: true },
    }) : [];
    const { comment, notifications, updatedAt } = await prisma.$transaction(async (tx) => {
      const { updatedAt } = await tx.issue.update({ where: { id }, data: { updatedAt: new Date() }, select: { updatedAt: true } });
      const comment = await tx.comment.create({
        data: { issueId: id, authorId: request.currentUser.id, body },
        select: { id: true, body: true, createdAt: true, author: { select: authorSelect } },
      });
      const notifications = await notifyIssue(tx, id, request.currentUser.id, "COMMENTED",
        `${project.name} #${request.params.number} 有新评论`, recipients.map(({ userId }) => userId), "MENTIONED",
        `你在 ${project.name} #${request.params.number} 中被提及`);
      return { comment, notifications, updatedAt };
    });
    publishNotifications(app.realtime, notifications);
    await publishChange(id, updatedAt, request.currentUser.id, recipients.map(({ userId }) => userId));
    return reply.code(201).send(comment);
  });

  async function publishChange(issueId: number, updatedAt: Date, actorId: number, additional: number[] = []) {
    try {
      const recipients = await issueRelatedUserIds(prisma, issueId, [actorId, ...additional]);
      app.realtime.publish(recipients, { type: "issue.changed", issueId, updatedAt: updatedAt.toISOString(), actorId });
    } catch (error) {
      app.log.warn({ err: error, issueId }, "Project issue realtime publication failed");
    }
  }

  app.put<{ Params: ProjectParams }>("/projects/:slug/issues/:number/subscription", async (request, reply) => {
    const { project } = await context(request, reply, "write");
    const { id: issueId } = await findIssue(project.id, request.params.number);
    const { subscribed } = subscriptionSchema.parse(request.body);
    const userId = request.currentUser.id;
    if (subscribed) {
      await prisma.subscription.upsert({
        where: { issueId_userId: { issueId, userId } }, create: { issueId, userId }, update: {},
      });
    } else {
      await prisma.subscription.deleteMany({ where: { issueId, userId } });
    }
    app.realtime.publish([userId], { type: "subscription.changed", issueId, subscribed });
    return { subscribed };
  });

  for (const method of ["PUT", "DELETE"] as const) {
    app.route<{ Params: ProjectParams }>({
      method, url: "/projects/:slug/issues/:number/notification-mute",
      async handler(request, reply) {
        const { project } = await context(request, reply, "write");
        const { id: issueId } = await findIssue(project.id, request.params.number);
        const userId = request.currentUser.id;
        const muted = method === "PUT";
        if (muted) {
          await prisma.issueNotificationMute.upsert({
            where: { userId_issueId: { userId, issueId } }, create: { userId, issueId }, update: {},
          });
        } else {
          await prisma.issueNotificationMute.deleteMany({ where: { userId, issueId } });
        }
        app.realtime.publish([userId], { type: "notification-mute.changed", issueId, muted });
        return { issueId, muted };
      },
    });
  }

  await projectBackupRoutes(app, prisma, attachments, async (request, reply) => (await context(request, reply, "admin")).project);
  await commitActionRoutes(app, prisma, async (request, reply) => (await context(request, reply, "admin")).project.id);
  await yunxiaoRoutes(app, prisma, yunxiao, async (request, reply, requireAdmin) => {
    if (requireAdmin) return (await context(request, reply, "admin")).project;
    const project = await prisma.project.findUnique({
      where: { slug: (request.params as ProjectParams).slug },
      select: { id: true, slug: true },
    });
    if (!project) throw new ApiError(404, "PROJECT_NOT_FOUND", "项目不存在");
    return project;
  });
  await exportRoutes(app, prisma, attachments, async (request, reply) => (await context(request, reply, "read")).project.id);
  await attachmentRoutes(app, prisma, attachments, async (request, reply, write, issueRoute) => {
    const { project, role } = await context(request, reply, write ? "write" : "read");
    const { id } = request.params as { id: string };
    const issueId = issueRoute
      ? (await findIssue(project.id, id)).id
      : undefined;
    return {
      projectId: project.id, projectAdmin: role === "ADMIN", readOnly: role === "VIEWER", ...(issueId !== undefined ? { issueId } : {}),
      baseUrl: `/api/projects/${project.slug}`,
    };
  });
}
