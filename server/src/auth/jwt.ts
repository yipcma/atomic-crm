import { SignJWT, jwtVerify, type JWTPayload } from "jose";
import { env } from "../env.js";
import { query } from "../db.js";

const secret = new TextEncoder().encode(env.jwtSecret);

export interface AccessClaims extends JWTPayload {
  cv?: number; // credential version the token was issued under
  sub: string; // user id
  type: "access";
}

export interface RefreshClaims extends JWTPayload {
  cv?: number; // credential version the token was issued under
  sub: string;
  type: "refresh";
}

export interface InviteClaims extends JWTPayload {
  cv?: number; // credential version the token was issued under
  sub: string; // user id
  type: "invite";
}

export interface SignupInviteClaims extends JWTPayload {
  type: "signup-invite";
  org: number;
}

export interface VerifyEmailClaims extends JWTPayload {
  sub: string; // user id
  type: "verify-email";
}

// Bumped whenever a password changes (see /auth/set-password). Tokens carry the
// value they were issued under, so a change retires them all, including a reset
// link that has just been used.
export async function currentCredentialVersion(
  userId: string,
): Promise<number> {
  const { rows } = await query<{ credential_version: number }>(
    "select credential_version from public.users where id = $1",
    [userId],
  );
  return rows[0]?.credential_version ?? 0;
}

export async function isCredentialCurrent(
  userId: string,
  claims: { cv?: number },
): Promise<boolean> {
  return (claims.cv ?? 0) === (await currentCredentialVersion(userId));
}

export async function signAccessToken(userId: string): Promise<string> {
  return new SignJWT({
    type: "access",
    cv: await currentCredentialVersion(userId),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(env.accessTokenTtl)
    .sign(secret);
}

export async function signRefreshToken(userId: string): Promise<string> {
  return new SignJWT({
    type: "refresh",
    cv: await currentCredentialVersion(userId),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(env.refreshTokenTtl)
    .sign(secret);
}

export async function verifyAccessToken(token: string): Promise<AccessClaims> {
  const { payload } = await jwtVerify(token, secret);
  if (payload.type !== "access") {
    throw new Error("Invalid token type");
  }
  return payload as AccessClaims;
}

export async function verifyRefreshToken(
  token: string,
): Promise<RefreshClaims> {
  const { payload } = await jwtVerify(token, secret);
  if (payload.type !== "refresh") {
    throw new Error("Invalid token type");
  }
  return payload as RefreshClaims;
}

// Link token for setting a password (invite or reset). Valid until the
// password is set, which bumps the credential version and retires it.
export async function signInviteToken(userId: string): Promise<string> {
  return new SignJWT({
    type: "invite",
    cv: await currentCredentialVersion(userId),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(env.inviteTokenTtl)
    .sign(secret);
}

export async function verifyInviteToken(token: string): Promise<InviteClaims> {
  const { payload } = await jwtVerify(token, secret);
  if (payload.type !== "invite") {
    throw new Error("Invalid token type");
  }
  return payload as InviteClaims;
}

// Generic, user-agnostic invite an admin shares so anyone with the link can
// self-register a (non-admin) account into a specific organization.
export function signSignupInviteToken(organizationId: number): Promise<string> {
  return new SignJWT({ type: "signup-invite", org: organizationId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(env.genericInviteTtl)
    .sign(secret);
}

export async function verifySignupInviteToken(
  token: string,
): Promise<SignupInviteClaims> {
  const { payload } = await jwtVerify(token, secret);
  if (payload.type !== "signup-invite") {
    throw new Error("Invalid token type");
  }
  return payload as SignupInviteClaims;
}

export function signVerifyEmailToken(userId: string): Promise<string> {
  return new SignJWT({ type: "verify-email" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(env.inviteTokenTtl)
    .sign(secret);
}

export async function verifyVerifyEmailToken(
  token: string,
): Promise<VerifyEmailClaims> {
  const { payload } = await jwtVerify(token, secret);
  if (payload.type !== "verify-email") {
    throw new Error("Invalid token type");
  }
  return payload as VerifyEmailClaims;
}
