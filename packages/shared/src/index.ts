import { z } from "zod";

export const USER_ROLES = ["ADMIN", "USER"] as const;
export const BUSINESS_ROLES = ["MANAGEMENT", "DEVELOPMENT", "PRODUCT"] as const;
export const ISSUE_STATES = ["OPEN", "CLOSED"] as const;
export const MILESTONE_STATES = ["OPEN", "CLOSED"] as const;
export const SORT_FIELDS = ["createdAt", "updatedAt"] as const;
export const YUNXIAO_EDITIONS = ["CENTRAL", "REGION"] as const;
export const API_TOKEN_KINDS = ["PERSONAL", "DESKTOP"] as const;
export const DESKTOP_RELATION_REASONS = ["ASSIGNED", "MENTIONED", "FOLLOWING"] as const;
export const DESKTOP_RECENTLY_CLOSED_DAYS = [3, 7, 14, 30] as const;

export const usernameSchema = z.string().trim().min(3).max(40).regex(/^[a-zA-Z0-9_-]+$/);
export const passwordSchema = z.string().min(8).max(128);
export const idSchema = z.coerce.number().int().positive();
export const optionalEmailSchema = z.union([z.literal(""), z.string().email().max(254)]).optional();

export const loginSchema = z.object({ username: usernameSchema, password: z.string().min(1).max(128) });
export const createUserSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  displayName: z.string().trim().min(1).max(80),
  email: optionalEmailSchema,
});
export const registerUserSchema = createUserSchema.extend({
  inviteCode: z.string().trim().min(1).max(4000),
});
export const updateUserSchema = z.object({
  username: usernameSchema.optional(),
  displayName: z.string().trim().min(1).max(80).optional(),
  email: optionalEmailSchema,
  active: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, "At least one field is required");
export const updateUserRolesSchema = z.object({ roles: z.array(z.enum(BUSINESS_ROLES)).min(1).max(BUSINESS_ROLES.length) });
export const resetPasswordSchema = z.object({ password: passwordSchema });
export const updateProfileSchema = z.object({ displayName: z.string().trim().min(1).max(80) });
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
}).refine((value) => value.currentPassword !== value.newPassword, { path: ["newPassword"], message: "New password must differ from current password" });

export const platformSettingSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(500),
  logoUrl: z.union([z.literal(""), z.string().url().max(1000)]),
  defaultPageSize: z.number().int().min(5).max(100),
  allowUserCreateIssue: z.boolean(),
});

const aiUrlSchema = z.union([z.literal(""), z.string().trim().url().max(1000).refine((value) => ["http:", "https:"].includes(new URL(value).protocol), "AI URL must use HTTP or HTTPS")]);
export const adminPlatformSettingSchema = platformSettingSchema.extend({
  aiEnabled: z.boolean(),
  aiUrl: aiUrlSchema,
  aiModel: z.string().trim().max(200),
  aiApiKey: z.string().trim().min(1).max(4000).optional(),
  clearAiApiKey: z.boolean().default(false),
  aiMaxLabels: z.number().int().min(1).max(5),
  aiTimeoutSeconds: z.number().int().min(5).max(300).default(60),
  aiStructuredOutput: z.boolean().default(false),
  aiDisableThinking: z.boolean().default(false),
}).superRefine((value, context) => {
  if (value.aiEnabled && !value.aiUrl) context.addIssue({ code: "custom", path: ["aiUrl"], message: "AI URL is required when AI labeling is enabled" });
  if (value.aiEnabled && !value.aiModel) context.addIssue({ code: "custom", path: ["aiModel"], message: "AI model is required when AI labeling is enabled" });
  if (value.aiApiKey && value.clearAiApiKey) context.addIssue({ code: "custom", path: ["clearAiApiKey"], message: "Cannot set and clear the AI API key at the same time" });
});

export const labelSchema = z.object({
  name: z.string().trim().min(1).max(50),
  description: z.string().max(200).default(""),
  color: z.string().regex(/^[0-9a-fA-F]{6}$/),
});
export const commitActionSchema = z.object({
  name: z.string().trim().min(1).max(80),
  keyword: z.string().trim().toLowerCase().regex(/^[a-z][a-z_-]{0,15}$/),
  state: z.enum(ISSUE_STATES).nullable().default(null),
  labelIds: z.array(idSchema).max(30).default([]),
}).refine((value) => value.state !== null || value.labelIds.length > 0, { message: "A commit action must change the issue state or add at least one label" });
export const milestoneSchema = z.object({
  title: z.string().trim().min(1).max(100),
  description: z.string().max(1000).default(""),
  dueDate: z.string().datetime().nullable().optional(),
  state: z.enum(MILESTONE_STATES).default("OPEN"),
});

const relationsSchema = z.object({
  assigneeIds: z.array(idSchema).max(20).optional(),
  productOwnerIds: z.array(idSchema).max(20).optional(),
  developerOwnerIds: z.array(idSchema).max(20).optional(),
  labelIds: z.array(idSchema).max(30).optional(),
  milestoneId: idSchema.nullable().optional(),
});
export const projectSlugSchema = z.string().min(1).max(50).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const createIssueSchema = z.object({
  project: projectSlugSchema.optional(),
  title: z.string().trim().min(1).max(200),
  body: z.string().max(100_000).default(""),
}).merge(relationsSchema);
export const updateIssueSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  body: z.string().max(100_000).optional(),
  state: z.enum(ISSUE_STATES).optional(),
  updatedAt: z.string().datetime(),
}).merge(relationsSchema);
export const issueQuerySchema = z.object({
  project: projectSlugSchema.optional(),
  state: z.enum(ISSUE_STATES).optional(),
  authorId: idSchema.optional(),
  assigneeId: idSchema.optional(),
  labelId: idSchema.optional(),
  labelIds: z.string().trim().regex(/^\d+(,\d+)*$/).transform((value) => [...new Set(value.split(",").map(Number))]).refine((value) => value.length <= 30 && value.every((id) => Number.isSafeInteger(id) && id > 0)).optional(),
  milestoneId: idSchema.optional(),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(SORT_FIELDS).default("updatedAt"),
  order: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});
export const issueExportQuerySchema = issueQuerySchema.omit({ state: true, page: true, pageSize: true }).extend({
  closedFrom: z.string().datetime(),
  closedTo: z.string().datetime(),
}).superRefine((value, context) => {
  if (Date.parse(value.closedFrom) > Date.parse(value.closedTo)) context.addIssue({ code: "custom", path: ["closedTo"], message: "closedTo must not be earlier than closedFrom" });
});

export const commentSchema = z.object({ body: z.string().trim().min(1).max(50_000) });
export const updateCommentSchema = commentSchema.extend({ updatedAt: z.string().datetime().optional() });
export const subscriptionSchema = z.object({ subscribed: z.boolean() });
export const createApiTokenSchema = z.object({
  name: z.string().trim().min(1).max(100),
  expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365), z.null()]).default(90),
});

const yunxiaoBaseUrlSchema = z.string().trim().url().max(1000).transform((value) => value.replace(/\/+$/, ""));
export const yunxiaoIntegrationSchema = z.object({
  enabled: z.boolean(),
  edition: z.enum(YUNXIAO_EDITIONS),
  baseUrl: yunxiaoBaseUrlSchema,
  organizationId: z.string().trim().max(200).default(""),
  repositoryId: z.string().trim().min(1).max(1000),
  repositoryName: z.string().trim().max(300).default(""),
  repositoryWebUrl: z.union([z.literal(""), z.string().trim().url().max(1000)]).default(""),
  token: z.string().trim().min(1).max(4000).optional(),
  webhookSecret: z.string().min(1).max(4000).optional(),
}).superRefine((value, context) => {
  if (value.edition === "CENTRAL" && !value.organizationId) context.addIssue({ code: "custom", path: ["organizationId"], message: "Central edition requires an organization ID" });
});

export const yunxiaoTestSchema = z.object({
  token: z.string().trim().min(1).max(4000).optional(),
});

export const ossSettingSchema = z.object({
  storageMode: z.enum(["LOCAL", "S3", "WEBDAV"]),
  endpoint: z.string().trim().max(1000).default("").transform((value) => value.replace(/\/+$/, "")),
  region: z.string().trim().max(100).default(""),
  bucket: z.string().trim().max(63).default(""),
  prefix: z.string().trim().max(500).default("issueflow/attachments").transform((value) => value.replace(/^\/+|\/+$/g, "")),
  forcePathStyle: z.boolean().default(false),
  accessKeyId: z.string().trim().min(1).max(1000).optional(),
  accessKeySecret: z.string().trim().min(1).max(4000).optional(),
  clearCredentials: z.boolean().default(false),
  webdavUrl: z.string().trim().max(1000).default("").transform((value) => value.replace(/\/+$/, "")),
  webdavPath: z.string().trim().max(500).default("issueflow/attachments").transform((value) => value.replace(/^\/+|\/+$/g, "")),
  webdavUsername: z.string().trim().min(1).max(1000).optional(),
  webdavPassword: z.string().min(1).max(4000).optional(),
  clearWebdavCredentials: z.boolean().default(false),
}).superRefine((value, context) => {
  const validHttpUrl = (input: string) => { try { return ["http:", "https:"].includes(new URL(input).protocol); } catch { return false; } };
  const validPath = (input: string) => Boolean(input) && input.split("/").every((part) => Boolean(part) && part !== "." && part !== "..") && !/[\\\u0000-\u001f\u007f]/.test(input);
  if (value.endpoint && !validHttpUrl(value.endpoint)) context.addIssue({ code: "custom", path: ["endpoint"], message: "S3 endpoint must use HTTP or HTTPS" });
  if (value.bucket && (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(value.bucket) || value.bucket.includes("..") || /^\d{1,3}(\.\d{1,3}){3}$/.test(value.bucket))) context.addIssue({ code: "custom", path: ["bucket"], message: "Invalid S3 bucket name" });
  if (value.prefix && !validPath(value.prefix)) context.addIssue({ code: "custom", path: ["prefix"], message: "Invalid S3 object prefix" });
  if (value.webdavUrl && !validHttpUrl(value.webdavUrl)) context.addIssue({ code: "custom", path: ["webdavUrl"], message: "WebDAV URL must use HTTP or HTTPS" });
  if (value.webdavUrl) {
    try {
      const url = new URL(value.webdavUrl);
      if (url.username || url.password || url.search || url.hash) context.addIssue({ code: "custom", path: ["webdavUrl"], message: "WebDAV URL must not contain credentials, a query, or a fragment" });
    } catch { /* The protocol validation above reports the invalid URL. */ }
  }
  if (value.webdavPath && !validPath(value.webdavPath)) context.addIssue({ code: "custom", path: ["webdavPath"], message: "Invalid WebDAV path" });
  if (value.storageMode === "S3" && (!value.endpoint || !value.bucket || !value.prefix)) context.addIssue({ code: "custom", path: ["storageMode"], message: "S3 endpoint, bucket and object prefix are required" });
  if (value.storageMode === "WEBDAV" && (!value.webdavUrl || !value.webdavPath)) context.addIssue({ code: "custom", path: ["storageMode"], message: "WebDAV URL and path are required" });
  if (value.clearCredentials && (value.accessKeyId || value.accessKeySecret)) context.addIssue({ code: "custom", path: ["clearCredentials"], message: "Cannot set and clear S3 credentials at the same time" });
  if (value.clearWebdavCredentials && (value.webdavUsername || value.webdavPassword)) context.addIssue({ code: "custom", path: ["clearWebdavCredentials"], message: "Cannot set and clear WebDAV credentials at the same time" });
});

const isoDateTimeSchema = z.string().datetime();
const nullableIsoDateTimeSchema = isoDateTimeSchema.nullable();
const desktopDeviceNameSchema = z.string().trim().min(1).max(100);
const desktopPairingCodeSchema = z.string().trim().transform((value) => value.replace(/[\s-]/g, "").toUpperCase()).refine((value) => /^[A-HJ-NP-Z2-9]{8}$/.test(value), "Invalid pairing code");
const desktopPairingIdSchema = z.string().uuid();
const desktopDeviceSecretSchema = z.string().min(43).max(128).regex(/^[A-Za-z0-9_-]+$/);

export const createDesktopPairingSchema = z.object({
  deviceName: desktopDeviceNameSchema,
});
export const desktopPairingCreateResponseSchema = z.object({
  pairingId: desktopPairingIdSchema,
  deviceSecret: desktopDeviceSecretSchema,
  userCode: z.string().regex(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/),
  verificationUrl: z.string().url().max(2000),
  expiresAt: isoDateTimeSchema,
  pollIntervalSeconds: z.number().int().min(1).max(60),
});
export const desktopPairingVerifyQuerySchema = z.object({ code: desktopPairingCodeSchema });
export const desktopPairingVerificationSchema = z.object({
  pairingId: desktopPairingIdSchema,
  deviceName: desktopDeviceNameSchema,
  expiresAt: isoDateTimeSchema,
  approvedAt: nullableIsoDateTimeSchema,
  consumedAt: nullableIsoDateTimeSchema,
});
export const desktopPairingApprovalSchema = z.object({ code: desktopPairingCodeSchema });
export const desktopPairingApprovalResponseSchema = z.object({
  pairingId: desktopPairingIdSchema,
  status: z.literal("APPROVED"),
  approvedAt: isoDateTimeSchema,
});
export const desktopPairingExchangeSchema = z.object({ deviceSecret: desktopDeviceSecretSchema });

export const desktopApiTokenSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(100),
  prefix: z.string().min(1).max(100),
  kind: z.literal("DESKTOP"),
  deviceName: desktopDeviceNameSchema.nullable(),
  expiresAt: nullableIsoDateTimeSchema,
  createdAt: isoDateTimeSchema,
});
export const desktopPairingExchangeResponseSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("PENDING"),
    expiresAt: isoDateTimeSchema,
    retryAfterSeconds: z.number().int().min(1).max(60),
  }),
  z.object({
    status: z.literal("AUTHORIZED"),
    token: z.string().min(1).max(4000),
    apiToken: desktopApiTokenSchema,
  }),
]);

export const desktopNotificationSchema = z.object({
  id: idSchema,
  issueId: idSchema.nullable(),
  type: z.string().min(1).max(100),
  message: z.string().max(10_000),
  readAt: nullableIsoDateTimeSchema,
  createdAt: isoDateTimeSchema,
});
export const desktopUserSummarySchema = z.object({
  id: idSchema,
  username: z.string().min(1).max(40),
  displayName: z.string().min(1).max(80),
});
export const desktopLabelSummarySchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(50),
  color: z.string().regex(/^[0-9a-fA-F]{6}$/),
});
export const desktopIssueSummarySchema = z.object({
  id: idSchema,
  project: z.object({ slug: z.string().min(1), name: z.string().min(1) }).optional(),
  canEdit: z.boolean().optional(),
  title: z.string().min(1).max(200),
  state: z.enum(ISSUE_STATES),
  bodyExcerpt: z.string().max(2000),
  updatedAt: isoDateTimeSchema,
  closedAt: nullableIsoDateTimeSchema,
  relationReasons: z.array(z.enum(DESKTOP_RELATION_REASONS)).min(1).max(DESKTOP_RELATION_REASONS.length),
  assignees: z.array(desktopUserSummarySchema).max(40),
  labels: z.array(desktopLabelSummarySchema).max(2),
  additionalLabelCount: z.number().int().nonnegative(),
  unreadCount: z.number().int().nonnegative(),
  subscribed: z.boolean(),
  muted: z.boolean(),
  latestNotification: desktopNotificationSchema.nullable(),
});
export const desktopOverviewSchema = z.object({
  generatedAt: isoDateTimeSchema,
  unreadCount: z.number().int().nonnegative(),
  sections: z.object({
    assignedOpen: z.array(desktopIssueSummarySchema).max(50),
    followedOpen: z.array(desktopIssueSummarySchema).max(50),
    recentlyClosed: z.array(desktopIssueSummarySchema).max(50),
  }),
  totals: z.object({
    assignedOpen: z.number().int().nonnegative(),
    followedOpen: z.number().int().nonnegative(),
    recentlyClosed: z.number().int().nonnegative(),
  }),
});

const desktopPreferenceFields = {
  systemNotificationsEnabled: z.boolean(),
  assignmentNotificationsEnabled: z.boolean(),
  mentionNotificationsEnabled: z.boolean(),
  statusNotificationsEnabled: z.boolean(),
  assigneeNotificationsEnabled: z.boolean(),
  commentNotificationsEnabled: z.boolean(),
  doNotDisturbEnabled: z.boolean(),
  doNotDisturbStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  doNotDisturbEnd: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  timeZone: z.string().trim().min(1).max(100),
  recentlyClosedDays: z.union(DESKTOP_RECENTLY_CLOSED_DAYS.map((days) => z.literal(days))),
};
export const desktopPreferenceSchema = z.object({
  ...desktopPreferenceFields,
  updatedAt: isoDateTimeSchema,
});
export const updateDesktopPreferenceSchema = z.object(desktopPreferenceFields).partial()
  .refine((value) => Object.keys(value).length > 0, "At least one field is required");

export const issueNotificationMuteSchema = z.object({
  issueId: idSchema,
  muted: z.boolean(),
  createdAt: nullableIsoDateTimeSchema,
});
export const issueNotificationMuteListSchema = z.object({
  issueIds: z.array(idSchema),
});

export const realtimeEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), protocolVersion: z.literal(1), serverTime: isoDateTimeSchema }),
  z.object({ type: z.literal("issue.changed"), issueId: idSchema, updatedAt: isoDateTimeSchema, actorId: idSchema }),
  z.object({ type: z.literal("notification.created"), notification: desktopNotificationSchema }),
  z.object({ type: z.literal("notification.read"), issueId: idSchema.nullable(), notificationIds: z.array(idSchema), readAt: isoDateTimeSchema }),
  z.object({ type: z.literal("subscription.changed"), issueId: idSchema, subscribed: z.boolean() }),
  z.object({ type: z.literal("notification-mute.changed"), issueId: idSchema, muted: z.boolean() }),
  z.object({ type: z.literal("preferences.changed"), updatedAt: isoDateTimeSchema }),
  z.object({ type: z.literal("ping"), sentAt: isoDateTimeSchema }),
]);

export type LoginInput = z.infer<typeof loginSchema>;
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type RegisterUserInput = z.infer<typeof registerUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type PlatformSettingInput = z.infer<typeof platformSettingSchema>;
export type AdminPlatformSettingInput = z.infer<typeof adminPlatformSettingSchema>;
export type LabelInput = z.infer<typeof labelSchema>;
export type CommitActionInput = z.infer<typeof commitActionSchema>;
export type MilestoneInput = z.infer<typeof milestoneSchema>;
export type CreateIssueInput = z.infer<typeof createIssueSchema>;
export type UpdateIssueInput = z.infer<typeof updateIssueSchema>;
export type IssueQuery = z.infer<typeof issueQuerySchema>;
export type IssueExportQuery = z.infer<typeof issueExportQuerySchema>;
export type CreateApiTokenInput = z.infer<typeof createApiTokenSchema>;
export type YunxiaoIntegrationInput = z.infer<typeof yunxiaoIntegrationSchema>;
export type OssSettingInput = z.infer<typeof ossSettingSchema>;
export type CreateDesktopPairingInput = z.infer<typeof createDesktopPairingSchema>;
export type DesktopPairingCreateResponse = z.infer<typeof desktopPairingCreateResponseSchema>;
export type DesktopPairingVerifyQuery = z.infer<typeof desktopPairingVerifyQuerySchema>;
export type DesktopPairingVerification = z.infer<typeof desktopPairingVerificationSchema>;
export type DesktopPairingApprovalInput = z.infer<typeof desktopPairingApprovalSchema>;
export type DesktopPairingApprovalResponse = z.infer<typeof desktopPairingApprovalResponseSchema>;
export type DesktopPairingExchangeInput = z.infer<typeof desktopPairingExchangeSchema>;
export type DesktopPairingExchangeResponse = z.infer<typeof desktopPairingExchangeResponseSchema>;
export type DesktopApiToken = z.infer<typeof desktopApiTokenSchema>;
export type DesktopNotification = z.infer<typeof desktopNotificationSchema>;
export type DesktopUserSummary = z.infer<typeof desktopUserSummarySchema>;
export type DesktopLabelSummary = z.infer<typeof desktopLabelSummarySchema>;
export type DesktopIssueSummary = z.infer<typeof desktopIssueSummarySchema>;
export type DesktopOverview = z.infer<typeof desktopOverviewSchema>;
export type DesktopPreference = z.infer<typeof desktopPreferenceSchema>;
export type UpdateDesktopPreferenceInput = z.infer<typeof updateDesktopPreferenceSchema>;
export type IssueNotificationMute = z.infer<typeof issueNotificationMuteSchema>;
export type IssueNotificationMuteList = z.infer<typeof issueNotificationMuteListSchema>;
export type RealtimeEvent = z.infer<typeof realtimeEventSchema>;

export interface ApiErrorBody {
  error: { code: string; message: string; requestId: string; details?: unknown };
}

export interface Page<T> {
  items: T[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

export interface PublicUser {
  id: number;
  username: string;
  displayName: string;
  email: string | null;
  role: (typeof USER_ROLES)[number];
  roles: (typeof BUSINESS_ROLES)[number][];
  active: boolean;
  createdAt: string;
  updatedAt: string;
}
