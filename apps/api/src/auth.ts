import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PrismaClient, User, UserRole } from "@prisma/client";
import { ApiError } from "./errors";
export type UserWithRoles = User & { businessRoles?: UserRole[] };
export const hasRole = (user: UserWithRoles, role: string) => user.businessRoles?.some((item) => item.role === role) ?? false;
export const isAdmin = (user: UserWithRoles) => user.role === "ADMIN" || hasRole(user, "MANAGEMENT");

export const COOKIE_NAME = "issueflow_session";
export const API_TOKEN_PREFIX = "ift_";
export const hashCredential = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
export const generateApiToken = () => `${API_TOKEN_PREFIX}${crypto.randomBytes(32).toString("base64url")}`;
const DEFAULT_SESSION_TTL_DAYS = 30;

export function oidcOnlyEnabled() {
  const value = process.env.OIDC_ONLY?.trim().toLowerCase();
  if (!value || value === "false" || value === "0") return false;
  if (value === "true" || value === "1") return true;
  throw new Error("OIDC_ONLY must be true or false");
}

export function requirePasswordLogin(oidcOnly: boolean) {
  if (oidcOnly) throw new ApiError(403, "OIDC_ONLY", "This deployment requires OpenID Connect");
}

function sessionTtlDays() {
  const configured = Number(process.env.SESSION_TTL_DAYS ?? DEFAULT_SESSION_TTL_DAYS);
  return Number.isInteger(configured) && configured >= 1 && configured <= 365 ? configured : DEFAULT_SESSION_TTL_DAYS;
}

function secureCookieEnabled() {
  const configured = process.env.COOKIE_SECURE?.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(configured ?? "")) return true;
  if (["0", "false", "no", "off"].includes(configured ?? "")) return false;
  return process.env.NODE_ENV === "production";
}

export async function createSession(prisma: PrismaClient, userId: number, oidcProviderId: string | null = null) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + sessionTtlDays() * 24 * 60 * 60 * 1000);
  await prisma.session.create({ data: { userId, tokenHash: hashCredential(token), expiresAt, oidcProviderId } });
  return { token, expiresAt };
}

export async function deleteSession(prisma: PrismaClient, token?: string) {
  if (token) await prisma.session.deleteMany({ where: { tokenHash: hashCredential(token) } });
}

export async function optionalAuthentication(app: FastifyInstance, request: FastifyRequest, reply: FastifyReply) {
  if (request.headers.authorization !== undefined) return app.authenticate(request, reply);
  if (!request.cookies[COOKIE_NAME]) return;
  try {
    await app.authenticate(request, reply);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) throw error;
  }
}

export function installAuth(app: FastifyInstance, prisma: PrismaClient, requiredOidcProvider?: string) {
  app.decorate("authenticate", async (request) => {
    const authorization = request.headers.authorization;
    if (authorization !== undefined) {
      const match = authorization.match(/^Bearer\s+(\S+)$/i);
      if (!match?.[1]) throw new ApiError(401, "API_TOKEN_INVALID", "API token is invalid");
      const now = new Date();
      const apiToken = await prisma.apiToken.findUnique({ where: { tokenHash: hashCredential(match[1]) }, include: { user: { include: { businessRoles: true } } } });
      if (!apiToken) throw new ApiError(401, "API_TOKEN_INVALID", "API token is invalid");
      if (apiToken.expiresAt && apiToken.expiresAt <= now) {
        await prisma.apiToken.deleteMany({ where: { id: apiToken.id } });
        app.realtime.disconnectToken(apiToken.id);
        throw new ApiError(401, "API_TOKEN_EXPIRED", "API token has expired");
      }
      if (!apiToken.user.active) throw new ApiError(401, "API_TOKEN_INVALID", "API token is invalid");
      if (!apiToken.lastUsedAt || apiToken.lastUsedAt.getTime() < now.getTime() - 5 * 60 * 1000) {
        await prisma.apiToken.updateMany({ where: { id: apiToken.id }, data: { lastUsedAt: now } });
      }
      request.currentUser = apiToken.user;
      request.apiTokenId = apiToken.id;
      request.apiTokenExpiresAt = apiToken.expiresAt;
      return;
    }
    const token = request.cookies[COOKIE_NAME];
    if (!token) throw new ApiError(401, "UNAUTHENTICATED", "Authentication required");
    const session = await prisma.session.findUnique({ where: { tokenHash: hashCredential(token) }, include: { user: { include: { businessRoles: true } } } });
    if (!session || session.expiresAt <= new Date() || !session.user.active || (requiredOidcProvider !== undefined && session.oidcProviderId !== requiredOidcProvider)) {
      if (session) await prisma.session.deleteMany({ where: { id: session.id } });
      throw new ApiError(401, "SESSION_EXPIRED", "Session is invalid or expired");
    }
    request.currentUser = session.user;
  });
  app.decorate("requireAdmin", async (request, reply) => {
    await app.authenticate(request, reply);
    if (!isAdmin(request.currentUser)) throw new ApiError(403, "FORBIDDEN", "Administrator access required");
  });
}

export const cookieOptions = (expiresAt?: Date) => ({
  path: "/", httpOnly: true, sameSite: "lax" as const,
  secure: secureCookieEnabled(), ...(expiresAt ? { expires: expiresAt } : {}),
});
