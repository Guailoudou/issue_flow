import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { ApiError } from "../errors";
import { resolveAttachmentPath, resolveUploadDir, type AttachmentRouteOptions } from "./attachments";

const MAX_BYTES = 64 * 1024 * 1024;
const envelopeSchema = z.object({
  format: z.literal("issueflow-project-backup"),
  version: z.literal(1),
  payload: z.string(),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
});
const dataInclude = {
  labels: true,
  milestones: true,
  yunxiao: true,
  commitActions: { include: { labels: true } },
  issues: { include: {
    assignees: true, labels: true, comments: true, timeline: true, subscriptions: true,
    notifications: true, notificationMutes: true, codeReferences: true, attachments: true,
  } },
} satisfies Prisma.ProjectInclude;
type Snapshot = Prisma.ProjectGetPayload<{ include: typeof dataInclude }>;
type Backup = Omit<Snapshot, "backupSigningKey"> & { files: Record<string, string> };

const sign = (key: string, payload: string) => createHmac("sha256", Buffer.from(key, "hex")).update(payload).digest();
const date = (value: Date) => new Date(value);
const nullableDate = (value: Date | null) => value ? date(value) : null;

async function signingKey(prisma: PrismaClient, id: number) {
  await prisma.project.updateMany({ where: { id, backupSigningKey: null }, data: { backupSigningKey: randomBytes(32).toString("hex") } });
  const project = await prisma.project.findUniqueOrThrow({ where: { id }, select: { backupSigningKey: true } });
  if (!project.backupSigningKey) throw new ApiError(500, "PROJECT_BACKUP_KEY_MISSING", "无法读取项目备份密钥");
  return project.backupSigningKey;
}

async function readEnvelope(request: FastifyRequest) {
  if ((request.query as { confirm?: string }).confirm !== "OVERWRITE") {
    throw new ApiError(400, "BACKUP_CONFIRMATION_REQUIRED", "需要确认覆盖项目数据");
  }
  try {
    const part = await request.file({ limits: { files: 1, parts: 2, fileSize: MAX_BYTES } });
    if (!part || part.fieldname !== "backup") throw new ApiError(400, "BACKUP_FILE_REQUIRED", "需要上传项目备份文件");
    const contents = JSON.parse((await part.toBuffer()).toString("utf8")) as unknown;
    const result = envelopeSchema.safeParse(contents);
    if (!result.success) throw new ApiError(400, "INVALID_BACKUP", "项目备份格式不正确");
    return result.data;
  } catch (error) {
    if (error instanceof SyntaxError) throw new ApiError(400, "INVALID_BACKUP", "项目备份不是有效 JSON");
    if ((error as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") throw new ApiError(413, "BACKUP_TOO_LARGE", "项目备份超过 64 MiB");
    throw error;
  }
}

async function restoreProject(tx: Prisma.TransactionClient, backup: Backup, stagedNames: Map<number, string>) {
  const projectId = backup.id;
  const previous = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { nextIssueNumber: true } });
  const previousFiles = await tx.issueAttachment.findMany({ where: { issue: { projectId } }, select: { storageName: true, storageType: true } });
  await tx.issue.deleteMany({ where: { projectId } });
  await tx.commitAction.deleteMany({ where: { projectId } });
  await tx.label.deleteMany({ where: { projectId } });
  await tx.milestone.deleteMany({ where: { projectId } });
  await tx.yunxiaoIntegration.deleteMany({ where: { projectId } });
  await tx.project.update({
    where: { id: projectId },
    data: {
      name: backup.name, requireLoginToView: backup.requireLoginToView,
      allowNonMemberSubmit: backup.allowNonMemberSubmit,
      nextIssueNumber: Math.max(backup.nextIssueNumber, previous.nextIssueNumber),
    },
  });

  await tx.label.createMany({ data: backup.labels.map((row) => ({ ...row, projectId, createdAt: date(row.createdAt), updatedAt: date(row.updatedAt) })) });
  await tx.milestone.createMany({ data: backup.milestones.map((row) => ({
    ...row, projectId, dueDate: nullableDate(row.dueDate), createdAt: date(row.createdAt), updatedAt: date(row.updatedAt),
  })) });
  for (const { labels, ...action } of backup.commitActions) {
    await tx.commitAction.create({
      data: { ...action, projectId, createdAt: date(action.createdAt), updatedAt: date(action.updatedAt),
        labels: { create: labels.map(({ labelId }) => ({ labelId })) } },
    });
  }
  if (backup.yunxiao) {
    const integration = backup.yunxiao;
    await tx.yunxiaoIntegration.create({
      data: { ...integration, projectId, createdAt: date(integration.createdAt), updatedAt: date(integration.updatedAt), lastTestedAt: nullableDate(integration.lastTestedAt) },
    });
  }
  for (const row of backup.issues) {
    const { assignees, labels, comments, timeline, subscriptions, notifications, notificationMutes, codeReferences, attachments, ...issue } = row;
    await tx.issue.create({ data: {
      ...issue, projectId, createdAt: date(issue.createdAt), updatedAt: date(issue.updatedAt), closedAt: nullableDate(issue.closedAt),
    } });
    await tx.issueAssignee.createMany({ data: assignees });
    await tx.issueLabel.createMany({ data: labels });
    await tx.comment.createMany({ data: comments.map((item) => ({ ...item, createdAt: date(item.createdAt), updatedAt: date(item.updatedAt), deletedAt: nullableDate(item.deletedAt) })) });
    await tx.timelineEvent.createMany({ data: timeline.map((item) => ({ ...item, createdAt: date(item.createdAt) })) });
    await tx.subscription.createMany({ data: subscriptions.map((item) => ({ ...item, createdAt: date(item.createdAt) })) });
    await tx.notification.createMany({ data: notifications.map((item) => ({ ...item, createdAt: date(item.createdAt), readAt: nullableDate(item.readAt) })) });
    await tx.issueNotificationMute.createMany({ data: notificationMutes.map((item) => ({ ...item, createdAt: date(item.createdAt) })) });
    await tx.codeReference.createMany({ data: codeReferences.map((item) => ({ ...item, createdAt: date(item.createdAt), updatedAt: date(item.updatedAt) })) });
    await tx.issueAttachment.createMany({ data: attachments.map((item) => ({
      ...item, storageType: "LOCAL", storageName: stagedNames.get(item.id)!, createdAt: date(item.createdAt),
    })) });
  }
  return previousFiles;
}

export async function projectBackupRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  options: AttachmentRouteOptions | undefined,
  requireProjectAdmin: (request: FastifyRequest, reply: FastifyReply) => Promise<{ id: number; slug: string }>,
) {
  const uploadDir = resolveUploadDir(options?.uploadDir);
  const endpoint = "/projects/:slug/settings/backup";
  const directoryFor = (id: number) => path.join(uploadDir, "projects", String(id));

  app.get(`${endpoint}/export`, async (request, reply) => {
    const project = await requireProjectAdmin(request, reply);
    const key = await signingKey(prisma, project.id);
    const { backupSigningKey: _secret, ...snapshot } = await prisma.project.findUniqueOrThrow({
      where: { id: project.id }, include: dataInclude,
    });
    const files: Record<string, string> = {};
    let bytes = 0;
    for (const issue of snapshot.issues) {
      for (const file of issue.attachments) {
        if (file.storageType !== "LOCAL") throw new ApiError(409, "UNSUPPORTED_PROJECT_STORAGE", "项目备份仅支持项目本地附件");
        const content = await readFile(resolveAttachmentPath(directoryFor(project.id), file.storageName));
        if (content.length !== file.size) throw new ApiError(409, "BACKUP_ATTACHMENT_CHANGED", "附件内容已变化，请重试导出");
        const encoded = content.toString("base64");
        bytes += encoded.length;
        if (bytes > MAX_BYTES) throw new ApiError(413, "BACKUP_TOO_LARGE", "项目备份超过 64 MiB");
        files[file.id] = encoded;
      }
    }
    const payload = JSON.stringify({ ...snapshot, files } satisfies Backup);
    const envelope = JSON.stringify({ format: "issueflow-project-backup", version: 1, payload, signature: sign(key, payload).toString("hex") });
    if (Buffer.byteLength(envelope) > MAX_BYTES) throw new ApiError(413, "BACKUP_TOO_LARGE", "项目备份超过 64 MiB");
    return reply.type("application/json; charset=utf-8").header("Content-Disposition", `attachment; filename="issueflow-${project.slug}.json"`).send(envelope);
  });

  app.post(`${endpoint}/import`, async (request, reply) => {
    const project = await requireProjectAdmin(request, reply);
    const envelope = await readEnvelope(request);
    const key = await signingKey(prisma, project.id);
    if (!timingSafeEqual(sign(key, envelope.payload), Buffer.from(envelope.signature, "hex"))) {
      throw new ApiError(400, "INVALID_BACKUP_SIGNATURE", "备份签名无效或备份来自其他项目");
    }
    // The authenticated payload was generated by this project's versioned exporter.
    const backup = JSON.parse(envelope.payload) as Backup;
    if (backup.id !== project.id || backup.slug !== project.slug) throw new ApiError(400, "INVALID_BACKUP_PROJECT", "备份不属于当前项目");
    const directory = directoryFor(project.id);
    const staged = new Map<number, string>();
    let previous: { storageName: string; storageType: string }[];
    try {
      await mkdir(directory, { recursive: true });
      for (const issue of backup.issues) {
        for (const file of issue.attachments) {
          const name = `${randomUUID()}.bin`;
          const contents = Buffer.from(backup.files[file.id] ?? "", "base64");
          if (contents.length !== file.size) throw new ApiError(400, "INVALID_BACKUP_ATTACHMENT", "备份附件大小不正确");
          await writeFile(resolveAttachmentPath(directory, name), contents, { flag: "wx" });
          staged.set(file.id, name);
        }
      }
      previous = await prisma.$transaction(async (tx) => {
        const member = await tx.projectMember.findUnique({
          where: { projectId_userId: { projectId: project.id, userId: request.currentUser.id } },
        });
        if (member?.role !== "ADMIN") throw new ApiError(403, "FORBIDDEN", "需要项目管理员权限");
        return restoreProject(tx, backup, staged);
      }, { timeout: 120_000 });
    } catch (error) {
      await Promise.all([...staged.values()].map((name) => unlink(resolveAttachmentPath(directory, name)).catch(() => undefined)));
      throw error;
    }
    await Promise.all(previous.filter((file) => file.storageType === "LOCAL")
      .map((file) => unlink(resolveAttachmentPath(directory, file.storageName)).catch(() => undefined)));
    return { ok: true, message: "已恢复当前项目数据" };
  });
}
