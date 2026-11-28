import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { OssSetting, PrismaClient } from "@prisma/client";
import { ApiError } from "../errors";
import { asOssError, createOssClient, type OssOptions } from "../storage/oss";
import { asWebDavError, createWebDavClient, type WebDavOptions } from "../storage/webdav";
import { isAdmin, parseId, timelineData } from "../utils";

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MAX_ATTACHMENTS = 20;
const uploaderSelect = { id: true, username: true, displayName: true, email: true, role: true, active: true, createdAt: true, updatedAt: true } as const;

export interface AttachmentRouteOptions { uploadDir?: string; oss?: OssOptions; webdav?: WebDavOptions }

function defaultUploadDir() {
  const cwd = process.cwd();
  return path.resolve(cwd, path.basename(cwd) === "api" ? "uploads" : "apps/api/uploads");
}

export function resolveUploadDir(option?: string) {
  return path.resolve(option || process.env.UPLOAD_DIR || defaultUploadDir());
}

const PREVIEWABLE_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const isPreviewableImageMime = (mimeType: string) => PREVIEWABLE_IMAGE_MIMES.has(mimeType.toLowerCase());

export async function readAttachmentBuffer(prisma: PrismaClient, uploadDir: string, attachment: { storageType: string; storageName: string }, options: AttachmentRouteOptions = {}) {
  if (attachment.storageType === "LOCAL") return readFile(resolveAttachmentPath(uploadDir, attachment.storageName));
  const setting = await prisma.ossSetting.findUnique({ where: { id: 1 } });
  if (!setting) throw new ApiError(503, "REMOTE_STORAGE_NOT_CONFIGURED", "Remote storage is not configured");
  try {
    if (attachment.storageType === "WEBDAV") return await createWebDavClient(setting, options.webdav).get(attachment.storageName);
    const result = await createOssClient(setting, options.oss).get(attachment.storageName);
    if (!result.content) throw new ApiError(404, "ATTACHMENT_CONTENT_NOT_FOUND", "Attachment content not found");
    return Buffer.from(result.content);
  } catch (error) { throw attachment.storageType === "WEBDAV" ? asWebDavError(error, "download") : asOssError(error, "download"); }
}

export async function deleteAttachmentContent(prisma: PrismaClient, uploadDir: string, attachment: { storageType: string; storageName: string }, options: AttachmentRouteOptions = {}, knownSetting?: OssSetting | null) {
  if (attachment.storageType === "LOCAL") return unlink(resolveAttachmentPath(uploadDir, attachment.storageName));
  const setting = knownSetting === undefined ? await prisma.ossSetting.findUnique({ where: { id: 1 } }) : knownSetting;
  if (!setting) return;
  if (attachment.storageType === "WEBDAV") return createWebDavClient(setting, options.webdav).delete(attachment.storageName);
  return createOssClient(setting, options.oss).delete(attachment.storageName);
}

function normalizedMimeType(value: string | undefined) {
  const mimeType = value?.trim().toLowerCase() ?? "";
  return mimeType.length <= 255 && /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mimeType) ? mimeType : "application/octet-stream";
}

export function resolveAttachmentPath(uploadDir: string, storageName: string) {
  if (!/^[0-9a-f-]{36}\.(png|jpg|gif|webp|bin)$/.test(storageName)) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found");
  const candidate = path.resolve(uploadDir, storageName);
  if (!candidate.startsWith(`${uploadDir}${path.sep}`)) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found");
  return candidate;
}

function serializeAttachment(attachment: {
  id: number; issueId: number; uploaderId: number; fileName: string; mimeType: string; size: number; createdAt: Date;
  uploader: typeof uploaderSelect extends never ? never : Record<string, unknown>;
}, url: string, canDelete: boolean, projectScoped: boolean) {
  return {
    id: attachment.id,
    ...(!projectScoped ? { issueId: attachment.issueId } : {}),
    fileName: attachment.fileName,
    mimeType: attachment.mimeType,
    size: attachment.size,
    url,
    createdAt: attachment.createdAt,
    uploader: projectScoped ? { displayName: attachment.uploader.displayName } : attachment.uploader,
    canDelete,
  };
}

type AttachmentScope = {
  projectId: number | null;
  projectAdmin: boolean;
  readOnly: boolean;
  issueId?: number;
  baseUrl: string;
};

export async function attachmentRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  options: AttachmentRouteOptions = {},
  projectScope?: (request: FastifyRequest, reply: FastifyReply, write: boolean, issueRoute: boolean) => Promise<AttachmentScope>,
) {
  const uploadDir = resolveUploadDir(options.uploadDir);
  const prefix = projectScope ? "/projects/:slug" : "";
  async function scope(request: FastifyRequest, reply: FastifyReply, write: boolean, issueRoute = false): Promise<AttachmentScope> {
    if (projectScope) return projectScope(request, reply, write, issueRoute);
    await app.authenticate(request, reply);
    const params = request.params as { id: string };
    return { projectId: null, projectAdmin: isAdmin(request.currentUser), readOnly: false, issueId: parseId(params.id), baseUrl: "/api" };
  }

  function mayDelete(request: FastifyRequest, access: AttachmentScope, uploaderId: number, authorId: number) {
    const userId = request.currentUser?.id;
    return !access.readOnly && (access.projectAdmin || userId === uploaderId || userId === authorId);
  }

  function view(attachment: Parameters<typeof serializeAttachment>[0], request: FastifyRequest, access: AttachmentScope, authorId: number) {
    return serializeAttachment(
      attachment, `${access.baseUrl}/attachments/${attachment.id}/content`,
      mayDelete(request, access, attachment.uploaderId, authorId), access.projectId !== null,
    );
  }

  app.get(`${prefix}/issues/:id/attachments`, async (request, reply) => {
    const access = await scope(request, reply, false, true);
    const issueId = access.issueId!;
    const issue = await prisma.issue.findUnique({ where: { id: issueId, projectId: access.projectId }, select: { authorId: true } });
    if (!issue) throw new ApiError(404, "ISSUE_NOT_FOUND", "Issue not found");
    const attachments = await prisma.issueAttachment.findMany({ where: { issueId }, orderBy: { createdAt: "asc" }, include: { uploader: { select: uploaderSelect } } });
    return { attachments: attachments.map((attachment) => view(attachment, request, access, issue.authorId)) };
  });

  app.post(`${prefix}/issues/:id/attachments`, async (request, reply) => {
    const access = await scope(request, reply, true, true);
    const issueId = access.issueId!;
    const issue = await prisma.issue.findUnique({ where: { id: issueId, projectId: access.projectId }, select: { authorId: true } });
    if (!issue) throw new ApiError(404, "ISSUE_NOT_FOUND", "Issue not found");
    if (projectScope && (access.readOnly || (!access.projectAdmin && request.currentUser.id !== issue.authorId))) {
      throw new ApiError(403, "FORBIDDEN", "没有上传附件的权限");
    }
    if (await prisma.issueAttachment.count({ where: { issueId } }) >= MAX_ATTACHMENTS) throw new ApiError(409, "ATTACHMENT_LIMIT_REACHED", `Each issue can contain at most ${MAX_ATTACHMENTS} attachments`);

    let part;
    try {
      part = await request.file({ limits: { files: 1, fileSize: MAX_FILE_SIZE, parts: 2 } });
    } catch (error) {
      if ((error as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") throw new ApiError(413, "ATTACHMENT_TOO_LARGE", "Attachment must not exceed 10 MiB");
      throw error;
    }
    if (!part || part.fieldname !== "file") throw new ApiError(400, "ATTACHMENT_FILE_REQUIRED", "Multipart field 'file' is required");
    const originalName = part.filename;
    if (!originalName || originalName.length > 255 || Buffer.byteLength(originalName, "utf8") > 255 || /[\u0000-\u001f\u007f]/.test(originalName)
      || originalName.includes("/") || originalName.includes("\\") || path.basename(originalName) !== originalName) {
      throw new ApiError(400, "INVALID_ATTACHMENT_NAME", "Invalid attachment file name");
    }
    let buffer: Buffer;
    try {
      buffer = await part.toBuffer();
    } catch (error) {
      if ((error as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") throw new ApiError(413, "ATTACHMENT_TOO_LARGE", "Attachment must not exceed 10 MiB");
      throw error;
    }
    if (!buffer.length) throw new ApiError(400, "INVALID_ATTACHMENT", "Attachment is empty");
    const mimeType = normalizedMimeType(part.mimetype);

    const ossSetting = projectScope ? null : await prisma.ossSetting.findUnique({ where: { id: 1 } });
    const storageMode = ossSetting?.storageMode ?? (ossSetting?.enabled ? "S3" : "LOCAL");
    const storageType = storageMode === "S3" ? "OSS" : storageMode;
    const storageName = storageType === "OSS" ? `${ossSetting!.prefix}/${randomUUID()}.bin` : storageType === "WEBDAV" ? `${ossSetting!.webdavPath}/${randomUUID()}.bin` : `${randomUUID()}.bin`;
    const directory = access.projectId === null ? uploadDir : path.join(uploadDir, "projects", String(access.projectId));
    const filePath = storageType === "LOCAL" ? resolveAttachmentPath(directory, storageName) : null;
    const ossClient = storageType === "OSS" ? createOssClient(ossSetting!, options.oss) : null;
    const webdavClient = storageType === "WEBDAV" ? createWebDavClient(ossSetting!, options.webdav) : null;
    try {
      if (ossClient) await ossClient.put(storageName, buffer, { mime: mimeType });
      else if (webdavClient) await webdavClient.put(storageName, buffer, mimeType);
      else {
        await mkdir(directory, { recursive: true });
        await writeFile(filePath!, buffer, { flag: "wx" });
      }
    } catch (error) {
      throw storageType === "OSS" ? asOssError(error, "upload") : storageType === "WEBDAV" ? asWebDavError(error, "upload") : error;
    }
    try {
      const attachment = await prisma.$transaction(async (tx) => {
        const count = await tx.issueAttachment.count({ where: { issueId } });
        if (count >= MAX_ATTACHMENTS) throw new ApiError(409, "ATTACHMENT_LIMIT_REACHED", `Each issue can contain at most ${MAX_ATTACHMENTS} attachments`);
        const created = await tx.issueAttachment.create({ data: {
          issueId, uploaderId: request.currentUser.id, fileName: originalName, storageName, storageType, mimeType, size: buffer.length,
        }, include: { uploader: { select: uploaderSelect } } });
        await tx.timelineEvent.create({ data: { issueId, actorId: request.currentUser.id, type: "ATTACHMENT_ADDED", data: timelineData({ attachmentId: created.id, fileName: originalName }) } });
        return created;
      });
      reply.status(201);
      return view(attachment, request, access, issue.authorId);
    } catch (error) {
      if (ossClient) await ossClient.delete(storageName).catch(() => undefined);
      else if (webdavClient) await webdavClient.delete(storageName).catch(() => undefined);
      else await unlink(filePath!).catch(() => undefined);
      throw error;
    }
  });

  app.get(`${prefix}/attachments/:id/content`, async (request, reply) => {
    const access = await scope(request, reply, false);
    const id = parseId((request.params as { id: string }).id);
    const attachment = await prisma.issueAttachment.findUnique({ where: { id, issue: { projectId: access.projectId } } });
    if (!attachment) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found");
    let content;
    if (attachment.storageType === "OSS") {
      const setting = await prisma.ossSetting.findUnique({ where: { id: 1 } });
      if (!setting) throw new ApiError(503, "S3_NOT_CONFIGURED", "S3 storage is not configured");
      try {
        const result = await createOssClient(setting, options.oss).getStream(attachment.storageName);
        if (!result.stream) throw new ApiError(404, "ATTACHMENT_CONTENT_NOT_FOUND", "Attachment content not found");
        content = result.stream;
      } catch (error) { throw asOssError(error, "download"); }
    } else if (attachment.storageType === "WEBDAV") {
      const setting = await prisma.ossSetting.findUnique({ where: { id: 1 } });
      if (!setting) throw new ApiError(503, "WEBDAV_NOT_CONFIGURED", "WebDAV storage is not configured");
      try { content = await createWebDavClient(setting, options.webdav).get(attachment.storageName); }
      catch (error) { throw asWebDavError(error, "download"); }
    } else {
      const directory = access.projectId === null ? uploadDir : path.join(uploadDir, "projects", String(access.projectId));
      const filePath = resolveAttachmentPath(directory, attachment.storageName);
      let fileStat;
      try { fileStat = await stat(filePath); }
      catch { throw new ApiError(404, "ATTACHMENT_CONTENT_NOT_FOUND", "Attachment content not found"); }
      if (!fileStat.isFile()) throw new ApiError(404, "ATTACHMENT_CONTENT_NOT_FOUND", "Attachment content not found");
      content = createReadStream(filePath);
    }
    reply.header("Content-Type", attachment.mimeType);
    reply.header("Content-Length", attachment.size);
    reply.header("Content-Disposition", `${isPreviewableImageMime(attachment.mimeType) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Cache-Control", projectScope ? "private, no-store" : "private, max-age=3600");
    return reply.send(content);
  });

  app.delete(`${prefix}/attachments/:id`, async (request, reply) => {
    const access = await scope(request, reply, true);
    const id = parseId((request.params as { id: string }).id);
    const attachment = await prisma.issueAttachment.findUnique({ where: { id, issue: { projectId: access.projectId } }, include: { issue: { select: { authorId: true } } } });
    if (!attachment) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found");
    if (!mayDelete(request, access, attachment.uploaderId, attachment.issue.authorId)) {
      throw new ApiError(403, "FORBIDDEN", "You do not have permission to delete this attachment");
    }
    await prisma.$transaction([
      prisma.issueAttachment.delete({ where: { id } }),
      prisma.timelineEvent.create({ data: { issueId: attachment.issueId, actorId: request.currentUser.id, type: "ATTACHMENT_REMOVED", data: timelineData({ attachmentId: id, fileName: attachment.fileName }) } }),
    ]);
    const directory = access.projectId === null ? uploadDir : path.join(uploadDir, "projects", String(access.projectId));
    await deleteAttachmentContent(prisma, directory, attachment, options).catch(() => undefined);
    return reply.status(204).send();
  });
}
