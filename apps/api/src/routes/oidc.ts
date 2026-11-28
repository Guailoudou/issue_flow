import { randomBytes } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import * as oidc from "openid-client";
import { z } from "zod";
import { COOKIE_NAME, cookieOptions, createSession, deleteSession, hashCredential, oidcOnlyEnabled } from "../auth";
import { ApiError } from "../errors";

const TRANSACTION_COOKIE = "issueflow_oidc";
const CALLBACK_PATH = "/api/auth/oidc/callback";
const TRANSACTION_MS = 5 * 60 * 1000;
const PROFILE_PATH = "/settings/profile";
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

export function oidcConfigFromEnv() {
  const only = oidcOnlyEnabled();
  const issuerValue = process.env.OIDC_ISSUER_URL?.trim();
  const clientId = process.env.OIDC_CLIENT_ID?.trim();
  const redirectValue = process.env.OIDC_REDIRECT_URI?.trim();
  const clientSecret = process.env.OIDC_CLIENT_SECRET;
  const authMethod = process.env.OIDC_TOKEN_AUTH_METHOD?.trim() || (clientSecret ? "client_secret_basic" : "none");
  if (!only && !issuerValue && !clientId && !redirectValue && !clientSecret && !process.env.OIDC_TOKEN_AUTH_METHOD) return null;
  if (!issuerValue || !clientId || !redirectValue) throw new Error("OIDC requires OIDC_ISSUER_URL, OIDC_CLIENT_ID and OIDC_REDIRECT_URI");
  const issuer = new URL(issuerValue);
  const redirect = new URL(redirectValue);
  const callbackIsLocalHttp = redirect.protocol === "http:" && LOCAL_HOSTS.includes(redirect.hostname) && process.env.NODE_ENV !== "production";
  if (issuer.protocol !== "https:" || issuer.search || issuer.hash || issuer.username || issuer.password) {
    throw new Error("OIDC_ISSUER_URL must be an HTTPS issuer URL without query, fragment or credentials");
  }
  if ((redirect.protocol !== "https:" && !callbackIsLocalHttp) || redirect.pathname !== CALLBACK_PATH
      || redirect.search || redirect.hash || redirect.username || redirect.password) {
    throw new Error("OIDC_REDIRECT_URI must point to the public /api/auth/oidc/callback URL");
  }
  if (!["none", "client_secret_basic", "client_secret_post"].includes(authMethod) || (authMethod !== "none" && !clientSecret)) {
    throw new Error("Invalid OIDC_TOKEN_AUTH_METHOD or missing OIDC_CLIENT_SECRET");
  }
  const auth = authMethod === "none" ? oidc.None() : authMethod === "client_secret_post" ? oidc.ClientSecretPost(clientSecret) : oidc.ClientSecretBasic(clientSecret);
  const signingAlg = process.env.OIDC_ID_TOKEN_SIGNING_ALG?.trim() || "RS256";
  if (!["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA", "Ed25519"].includes(signingAlg)) {
    throw new Error("OIDC_ID_TOKEN_SIGNING_ALG must be an asymmetric ID token signing algorithm");
  }
  const adminSubject = process.env.OIDC_ADMIN_SUBJECT;
  if (only && !adminSubject?.trim()) throw new Error("OIDC_ONLY requires OIDC_ADMIN_SUBJECT for the bootstrap administrator");
  const provisioning = process.env.OIDC_AUTO_PROVISION?.trim();
  return {
    issuer, redirect, clientId, auth, signingAlg, only, adminSubject,
    providerId: hashCredential(JSON.stringify([issuer.href, clientId, only ? adminSubject : null])),
    autoProvision: provisioning ? /^(true|1)$/i.test(provisioning) : only,
    label: process.env.OIDC_LOGIN_LABEL?.trim().slice(0, 80) || "使用单点登录",
  };
}

function returnPath(input: string | undefined, origin: string) {
  if (!input?.startsWith("/") || input.startsWith("//") || /[\\\u0000-\u0020\u007f]/.test(input)) return "/projects";
  const url = new URL(input, origin);
  if (url.origin !== origin || url.pathname.startsWith("//") || url.pathname === "/login" || url.pathname.startsWith("/api/")) return "/projects";
  return url.pathname + url.search + url.hash;
}

const stateSchema = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);

async function resolveUser(prisma: PrismaClient, claims: oidc.IDToken, linkUserId: number | null, autoProvision: boolean) {
  const key = { issuer: claims.iss, subject: claims.sub };
  const identity = () => prisma.oidcIdentity.findUnique({ where: { issuer_subject: key }, select: { user: { select: { id: true, active: true } } } });
  const existing = await identity();
  if (existing) {
    if (linkUserId !== null && existing.user.id !== linkUserId) throw new ApiError(409, "OIDC_IDENTITY_IN_USE", "OIDC identity is linked to another account");
    return existing.user;
  }
  if (linkUserId === null && !autoProvision) throw new ApiError(403, "OIDC_ACCOUNT_NOT_LINKED", "OIDC identity has not been linked");
  try {
    if (linkUserId !== null) {
      const member = await prisma.oidcIdentity.create({ data: { ...key, userId: linkUserId }, select: { user: { select: { id: true, active: true } } } });
      return member.user;
    }
    const displayName = (typeof claims.name === "string" && claims.name.trim()) || (typeof claims.preferred_username === "string" && claims.preferred_username.trim()) || "OIDC User";
    const email = claims.email_verified === true && typeof claims.email === "string" && claims.email.length <= 254 && z.email().safeParse(claims.email).success ? claims.email : null;
    return await prisma.user.create({
      data: {
        username: `oidc-${randomBytes(12).toString("hex")}`,
        displayName: displayName.slice(0, 80), email, passwordHash: "",
        oidcIdentities: { create: key },
      },
      select: { id: true, active: true },
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    const winner = await identity();
    if (!winner || (linkUserId !== null && winner.user.id !== linkUserId)) throw error;
    return winner.user;
  }
}

export async function oidcRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  settings: ReturnType<typeof oidcConfigFromEnv>,
  bootstrapAdminId: number,
) {
  app.get("/auth/oidc/config", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    return { enabled: Boolean(settings), only: settings?.only ?? false, label: settings?.label ?? "" };
  });
  if (!settings) return;
  const config = settings;

  const transactionCookie = { ...cookieOptions(), path: "/api/auth/oidc", secure: config.redirect.protocol === "https:" };
  let discovery: Promise<oidc.Configuration> | undefined;
  const provider = () => discovery ??= oidc.discovery(config.issuer, config.clientId,
    { id_token_signed_response_alg: config.signingAlg }, config.auth,
    { execute: [oidc.enableNonRepudiationChecks], timeout: 10 },
  ).then((configuration) => {
    const methods = configuration.serverMetadata().code_challenge_methods_supported;
    if (methods && !methods.includes("S256")) throw new Error("OIDC issuer does not advertise S256 PKCE");
    return configuration;
  }).catch((error: unknown) => {
    discovery = undefined;
    throw error;
  });

  function errorRedirect(reply: FastifyReply, target: string, error: unknown, retryPath?: string) {
    const code = error instanceof ApiError ? error.code : "OIDC_FAILED";
    const url = new URL(target, config.redirect.origin);
    url.searchParams.set("oidc_error", code);
    if (target === "/login" && retryPath) url.searchParams.set("returnTo", retryPath);
    return reply.redirect(url.pathname + url.search + url.hash, 303);
  }

  async function start(request: FastifyRequest, reply: FastifyReply, linkUserId: number | null) {
    reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
    const query = request.query as { returnTo?: string };
    const target = linkUserId === null ? returnPath(typeof query.returnTo === "string" ? query.returnTo : undefined, config.redirect.origin) : PROFILE_PATH;
    try {
      const configuration = await provider();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const codeVerifier = oidc.randomPKCECodeVerifier();
      const browser = randomBytes(32).toString("base64url");
      const previousBrowser = request.cookies[TRANSACTION_COOKIE];
      const authorization = oidc.buildAuthorizationUrl(configuration, {
        redirect_uri: config.redirect.href, response_type: "code", scope: "openid profile email",
        response_mode: "query", state, nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier), code_challenge_method: "S256",
        ...(linkUserId === null ? {} : { prompt: "select_account" }),
      });
      const expiresAt = new Date(Date.now() + TRANSACTION_MS);
      await prisma.$transaction([
        prisma.oidcTransaction.deleteMany({ where: { OR: [
          { expiresAt: { lte: new Date() } },
          ...(previousBrowser ? [{ browserHash: hashCredential(previousBrowser) }] : []),
        ] } }),
        prisma.oidcTransaction.create({ data: { stateHash: hashCredential(state), browserHash: hashCredential(browser), codeVerifier, nonce, returnTo: target, linkUserId, expiresAt } }),
      ]);
      return reply.setCookie(TRANSACTION_COOKIE, browser, { ...transactionCookie, expires: expiresAt }).redirect(authorization.href, 303);
    } catch {
      request.log.warn("OIDC authorization could not be initiated");
      return errorRedirect(reply, linkUserId === null ? "/login" : PROFILE_PATH, new ApiError(503, "OIDC_UNAVAILABLE", "OIDC provider unavailable"), target);
    }
  }

  app.get("/auth/oidc/start", (request, reply) => start(request, reply, null));

  app.post("/auth/oidc/link", { preHandler: app.authenticate }, (request, reply) => {
    if (config.only || request.apiTokenId !== undefined || request.headers.origin !== config.redirect.origin) {
      throw new ApiError(403, "OIDC_LINK_FORBIDDEN", "OIDC linking requires a same-origin browser session");
    }
    return start(request, reply, request.currentUser.id);
  });

  app.get("/auth/oidc/callback", { logLevel: "silent" }, async (request, reply) => {
    reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
    const callback = new URL(config.redirect);
    callback.search = new URL(request.url, config.redirect.origin).search;
    const state = stateSchema.safeParse(callback.searchParams.get("state"));
    const browser = request.cookies[TRANSACTION_COOKIE];
    if (!state.success || !browser) return errorRedirect(reply, "/login", new ApiError(400, "OIDC_EXPIRED", "OIDC transaction unavailable"));
    const key = { stateHash: hashCredential(state.data), browserHash: hashCredential(browser) };
    const flow = await prisma.oidcTransaction.findUnique({ where: key });
    if (!flow || (await prisma.oidcTransaction.deleteMany({ where: { ...key, expiresAt: { gt: new Date() } } })).count !== 1) {
      return errorRedirect(reply, "/login", new ApiError(400, "OIDC_EXPIRED", "OIDC transaction unavailable"));
    }
    reply.clearCookie(TRANSACTION_COOKIE, transactionCookie);
    const failurePath = flow.linkUserId === null ? "/login" : PROFILE_PATH;
    try {
      if (flow.linkUserId !== null) {
        if (config.only) throw new ApiError(403, "OIDC_LINK_FORBIDDEN", "Account linking is disabled in OIDC-only mode");
        await app.authenticate(request, reply);
        if (request.apiTokenId !== undefined || request.currentUser.id !== flow.linkUserId) throw new ApiError(403, "OIDC_LINK_FORBIDDEN", "Linking session changed");
      }
      const tokens = await oidc.authorizationCodeGrant(await provider(), callback, {
        expectedState: state.data, expectedNonce: flow.nonce, pkceCodeVerifier: flow.codeVerifier, idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (!claims?.sub || !claims.iss) throw new ApiError(401, "OIDC_FAILED", "Missing OIDC identity");
      const accountId = config.only && claims.sub === config.adminSubject ? bootstrapAdminId : flow.linkUserId;
      if (flow.linkUserId !== null && accountId !== flow.linkUserId) {
        throw new ApiError(409, "OIDC_IDENTITY_IN_USE", "OIDC identity belongs to the platform administrator");
      }
      const user = await resolveUser(prisma, claims, accountId, config.autoProvision);
      if (config.only && user.id === bootstrapAdminId && claims.sub !== config.adminSubject) {
        throw new ApiError(403, "OIDC_ADMIN_SUBJECT_MISMATCH", "OIDC identity is not authorized for the platform administrator");
      }
      if (!user.active) throw new ApiError(403, "OIDC_ACCOUNT_DISABLED", "OIDC account is disabled");
      if (flow.linkUserId !== null) return reply.redirect(`${PROFILE_PATH}?oidc_linked=1`, 303);
      const session = await createSession(prisma, user.id, config.providerId);
      await deleteSession(prisma, request.cookies[COOKIE_NAME]);
      reply.setCookie(COOKIE_NAME, session.token, { ...cookieOptions(session.expiresAt), secure: transactionCookie.secure });
      return reply.redirect(flow.returnTo, 303);
    } catch (error) {
      return errorRedirect(reply, failurePath, error, flow.returnTo);
    }
  });
}
