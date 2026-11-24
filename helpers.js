import { ObjectId } from "mongodb"

import { ROLES } from "./config.js"

/* -------------------------------------------------------------------------- */
/* Small helpers shared by the route files.                                   */
/* -------------------------------------------------------------------------- */

export function normalizeRole(value) {
  const role = String(value ?? "")
    .split(",")[0]
    .trim()

  return ROLES.includes(role) ? role : "seeker"
}

export function toObjectId(value) {
  if (!isObjectId(value)) return null
  return new ObjectId(value)
}

export function isObjectId(value) {
  return typeof value === "string" && ObjectId.isValid(value)
}

export function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** Returns a trimmed string, or null when the value is missing or too long. */
export function readTrimmedString(value, maxLength) {
  if (typeof value !== "string") return null

  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength) return null

  return trimmed
}

/** The only user fields that are ever sent to a client. */
export function publicUser(user) {
  return {
    id: user._id.toString(),
    name: typeof user.name === "string" ? user.name : "",
    email: typeof user.email === "string" ? user.email : "",
    role: normalizeRole(user.role),
    premium: user.premium === true,
  }
}
