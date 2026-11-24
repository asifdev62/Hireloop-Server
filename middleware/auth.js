import { ObjectId } from "mongodb"

import { sessions, users } from "../db.js"
import { publicUser, toObjectId } from "../helpers.js"

/* -------------------------------------------------------------------------- */
/* Authentication: reads the Better Auth session from the database.          */
/* -------------------------------------------------------------------------- */

/** The frontend sends "Authorization: Bearer <session token>". */
function readSessionToken(req) {
  const header = req.headers.authorization

  if (typeof header !== "string" || !header.startsWith("Bearer ")) {
    return null
  }

  const token = header.slice(7).trim()
  return token.length >= 16 && token.length <= 512 ? token : null
}

/** Returns the signed-in user, or null when the token is missing/expired. */
async function authenticate(req) {
  const token = readSessionToken(req)
  if (!token) return null

  const session = await sessions.findOne({ token })
  if (!session) return null

  const expiresAt =
    session.expiresAt instanceof Date
      ? session.expiresAt
      : new Date(session.expiresAt)

  if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= new Date()) {
    return null
  }

  const userId =
    session.userId instanceof ObjectId
      ? session.userId
      : toObjectId(String(session.userId ?? ""))

  if (!userId) return null

  const user = await users.findOne({ _id: userId })
  if (!user) return null

  return { user, session }
}

/** Blocks the request when there is no valid session. */
export async function requireAuth(req, res, next) {
  try {
    const result = await authenticate(req)

    if (!result) {
      return res.status(401).json({ message: "Authentication required" })
    }

    req.auth = {
      user: publicUser(result.user),
      rawUser: result.user,
    }

    next()
  } catch (error) {
    next(error)
  }
}

/** Blocks the request unless the user has one of the given roles. */
export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.auth) {
      return res.status(401).json({ message: "Authentication required" })
    }

    if (!allowedRoles.includes(req.auth.user.role)) {
      return res.status(403).json({ message: "You are not allowed to do this" })
    }

    next()
  }
}
