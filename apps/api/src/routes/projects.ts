import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { createIssueSchema, issueQuerySchema, labelSchema, milestoneSchema, subscriptionSchema, updateIssueSchema } from "@issueflow/shared";
import { z } from "zod";
import { COOKIE_NAME } from "../auth";
import { ApiError } from "../errors";
import { issueRelatedUserIds, mentionIds, notifyIssue, parseId, publishNotifications, timelineData } from "../utils";
import { yunxiaoRoutes, type YunxiaoRouteOptions } from "../integrations/yunxiao/routes";
import { commitActionRoutes } from "./admin";
import { projectBackupRoutes } from "./projectBackup";
import { exportRoutes } from "./export";
import { attachmentRoutes, type AttachmentRouteOptions } from "./attachments";

const projectSettings = z.object({
  name: z.string().trim().min(1).max(100),
  requireLoginToView: z.boolean(),
  allowNonMemberSubmit: z.boolean(),
});
const newProject = projectSettings.pick({ name: true }).extend({
  slug: z.string().min(1).max(50).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
});
const projectSelect = {
  id: true, slug: true, name: true, requireLoginToView: true, allowNonMemberSubmit: true,
} as const;
const authorSelect = { id: true, displayName: true } as const;
const issueSelect = {
  number: true, title: true, body: true, state: true, createdAt: true, updatedAt: true, closedAt: true,
  author: { select: authorSelect },
  labels: { select: { label: true } },
  milestone: true,
} as const;
const issueInput = createIssueSchema.pick({ title: true, body: true, labelIds: true, milestoneId: true }).strict();
const issueEdit = updateIssueSchema.pick({ title: true, body: true, state: true, updatedAt: true, labelIds: true, milestoneId: true })
  .strict().refine(({ title, body, state, labelIds, milestoneId }) => [title, body, state, labelIds, milestoneId].some((value) => value !== undefined));
const commentInput = z.object({ body: z.string().trim().min(1).max(20_000) }).strict();
type ProjectParams = { slug: string; number: string };

export async function projectRoutes(app: FastifyInstance, prisma: PrismaClient, attachments?: AttachmentRouteOptions, yunxiao?: YunxiaoRouteOptions) {
  async function context(request: FastifyRequest, reply: FastifyReply, access: "read" | "write" | "admin") {
    const { slug } = request.params as ProjectParams;
    const project = await prisma.project.findUnique({ where: { slug }, select: projectSelect });
    if (!project) throw new ApiError(404, "PROJECT_NOT_FOUND", "项目不存在");
    reply.header("Cache-Control", "private, no-store");

    if (access !== "read" || project.requireLoginToView) {
      await app.authenticate(request, reply);
    } else if (request.headers.authorization !== undefined || request.cookies[COOKIE_NAME]) {
      try {
        await app.authenticate(request, reply);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) throw error;
      }
    }

    const userId = request.currentUser?.id;
    const member = userId === undefined ? null : await prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId: project.id, userId } },
    });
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
    const { project } = await context(request, reply, "read");
    const [labels, milestones] = await prisma.$transaction([
      prisma.label.findMany({ where: { projectId: project.id }, orderBy: { name: "asc" } }),
      prisma.milestone.findMany({ where: { projectId: project.id }, orderBy: { title: "asc" } }),
    ]);
    return { labels, milestones };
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

  async function validateCatalog(tx: Pick<PrismaClient, "label" | "milestone">, projectId: number, labelIds: number[] | undefined, milestoneId: number | null | undefined) {
    if (labelIds?.length && await tx.label.count({ where: { projectId, id: { in: labelIds } } }) !== labelIds.length) {
      throw new ApiError(400, "INVALID_LABEL", "标签不属于此项目");
    }
    if (milestoneId && !await tx.milestone.findUnique({ where: { id: milestoneId, projectId }, select: { id: true } })) {
      throw new ApiError(400, "INVALID_MILESTONE", "里程碑不属于此项目");
    }
  }

  app.get("/projects", { preHandler: app.authenticate }, async (request) => ({
    items: await prisma.project.findMany({
      where: { members: { some: { userId: request.currentUser.id } } },
      select: projectSelect,
      orderBy: [{ name: "asc" }, { slug: "asc" }],
    }),
  }));

  app.post("/projects", { preHandler: app.authenticate }, async (request, reply) => {
    if (request.currentUser.role !== "ADMIN") throw new ApiError(403, "FORBIDDEN", "需要平台管理员权限");
    const input = newProject.parse(request.body);
    const project = await prisma.project.create({
      data: {
        ...input,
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
    const { name, requireLoginToView, allowNonMemberSubmit } = projectSettings.partial().strict().parse(request.body);
    return prisma.project.update({
      where: { id: project.id },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(requireLoginToView !== undefined ? { requireLoginToView } : {}),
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
    const { q, state, labelId, milestoneId, page, pageSize = 20, sort, order } = issueQuerySchema
      .pick({ q: true, state: true, labelId: true, milestoneId: true, page: true, pageSize: true, sort: true, order: true }).parse(request.query);
    const where = {
      projectId: project.id, ...(state ? { state } : {}),
      ...(labelId ? { labels: { some: { labelId } } } : {}),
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
        id: true,
        codeReferences: { select: { id: true, title: true, url: true, type: true, status: true } },
        comments: { where: { deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: {
          id: true, body: true, createdAt: true, author: { select: authorSelect },
        } },
      },
    });
    if (!issue) throw new ApiError(404, "ISSUE_NOT_FOUND", "Issue 不存在");
    const userId = request.currentUser?.id;
    const { id: issueId, ...detail } = issue;
    const subscribed = Boolean(userId && await prisma.subscription.findUnique({ where: { issueId_userId: { issueId, userId } }, select: { userId: true } }));
    const canEdit = role === "ADMIN" || (role !== "VIEWER" && issue.author.id === request.currentUser?.id);
    return { project: { ...project, role }, issue: detail, canEdit, subscribed };
  });

  app.post<{ Params: ProjectParams }>("/projects/:slug/issues", async (request, reply) => {
    const { project, role } = await context(request, reply, "write");
    requireSubmit(role, project.allowNonMemberSubmit);
    const { labelIds: inputLabels, milestoneId, ...input } = issueInput.parse(request.body);
    const labelIds = [...new Set(inputLabels ?? [])];
    const authorId = request.currentUser.id;
    const issue = await prisma.$transaction(async (tx) => {
      const { nextIssueNumber } = await tx.project.update({
        where: { id: project.id }, data: { nextIssueNumber: { increment: 1 } }, select: { nextIssueNumber: true },
      });
      await validateCatalog(tx, project.id, labelIds, milestoneId);
      return tx.issue.create({
        data: { ...input, projectId: project.id, number: nextIssueNumber - 1, authorId, milestoneId: milestoneId ?? null,
          labels: { create: labelIds.map((labelId) => ({ labelId })) },
          subscriptions: { create: { userId: authorId } },
          timeline: { create: { actorId: authorId, type: "ISSUE_CREATED", data: timelineData({ title: input.title }) } } },
        select: issueSelect,
      });
    });
    return reply.code(201).send(issue);
  });

  app.patch<{ Params: ProjectParams }>("/projects/:slug/issues/:number", async (request, reply) => {
    const { project, role } = await context(request, reply, "write");
    const { id, authorId, state: previousState } = await findIssue(project.id, request.params.number);
    if (role !== "ADMIN" && (role === "VIEWER" || authorId !== request.currentUser.id)) {
      throw new ApiError(403, "FORBIDDEN", "没有编辑该 Issue 的权限");
    }
    const { updatedAt, title, body, state, labelIds: inputLabels, milestoneId } = issueEdit.parse(request.body);
    const labelIds = inputLabels && [...new Set(inputLabels)];
    const stateChanged = state !== undefined && state !== previousState;
    const previousUpdate = new Date(updatedAt);
    const { issue, notifications } = await prisma.$transaction(async (tx) => {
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
      if (labelIds) {
        await tx.issueLabel.deleteMany({ where: { issueId: id } });
        await tx.issueLabel.createMany({ data: labelIds.map((labelId) => ({ issueId: id, labelId })) });
      }
      if (stateChanged) {
        await tx.timelineEvent.create({ data: {
          issueId: id, actorId: request.currentUser.id,
          type: state === "CLOSED" ? "ISSUE_CLOSED" : "ISSUE_REOPENED",
          data: timelineData({ from: previousState, to: state }),
        } });
      }
      const issue = await tx.issue.findUniqueOrThrow({ where: { id }, select: issueSelect });
      const notifications = await notifyIssue(tx, id, request.currentUser.id, stateChanged ? (state === "CLOSED" ? "ISSUE_CLOSED" : "ISSUE_REOPENED") : "ISSUE_EDITED", `${project.name} #${issue.number} 已更新`);
      return { issue, notifications };
    });
    publishNotifications(app.realtime, notifications);
    await publishChange(id, issue.updatedAt, request.currentUser.id);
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
