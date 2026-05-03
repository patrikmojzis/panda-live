import type {FastifyReply, FastifyRequest} from "fastify";
import {db} from "./db.js";
import {toWebHeaders} from "./http.js";
import {auth} from "./auth.js";

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string | null;
}

export async function getSessionUser(request: FastifyRequest): Promise<AuthenticatedUser | null> {
  const session = await auth.api.getSession({
    headers: toWebHeaders(request),
  });

  if (!session?.user) {
    return null;
  }

  return {
    id: session.user.id,
    email: session.user.email,
    name: session.user.name ?? null,
  };
}

export async function requireSession(request: FastifyRequest, reply: FastifyReply): Promise<AuthenticatedUser | null> {
  const user = await getSessionUser(request);
  if (!user) {
    await reply.status(401).send({error: "Authentication required."});
    return null;
  }

  return user;
}

export async function hasPasskey(userId: string): Promise<boolean> {
  const result = await db.query<{exists: boolean}>(
    'SELECT EXISTS (SELECT 1 FROM passkey WHERE "userId" = $1) AS exists',
    [userId],
  );

  return Boolean(result.rows[0]?.exists);
}

export async function requirePasskeySession(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<AuthenticatedUser | null> {
  const user = await requireSession(request, reply);
  if (!user) {
    return null;
  }

  if (!(await hasPasskey(user.id))) {
    await reply.status(403).send({error: "Passkey setup required."});
    return null;
  }

  return user;
}

export async function getPasskeySessionUser(request: FastifyRequest): Promise<AuthenticatedUser | null> {
  const user = await getSessionUser(request);
  if (!user || !(await hasPasskey(user.id))) {
    return null;
  }

  return user;
}
