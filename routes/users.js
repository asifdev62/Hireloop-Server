import { ROLES } from "../config.js"
import { users } from "../db.js"
import { normalizeRole, toObjectId } from "../helpers.js"
import { requireAuth, requireRole } from "../middleware/auth.js"
import { writeLimiter } from "../middleware/rate-limit.js"

/* -------------------------------------------------------------------------- */
/* User routes (profile + admin)                                              */
/* -------------------------------------------------------------------------- */

/**
 * Profile fields an authenticated user may edit. Nothing else is accepted:
 * `role`, `email`, `premium`, and verification flags stay server-owned.
 */
const PROFILE_LIMITS = {
  name: 80,
  headline: 120,
  phone: 40,
  location: 120,
  bio: 1500,
  image: 2048,
  skills: 500,
  portfolioUrl: 2048,
  linkedinUrl: 2048,
  githubUrl: 2048,
  resumeUrl: 2048,
  companyName: 120,
  companyWebsite: 2048,
  companySize: 60,
  industry: 100,
}

const PROFILE_KEYS = Object.keys(PROFILE_LIMITS)
const URL_FIELDS = [
  "portfolioUrl",
  "linkedinUrl",
  "githubUrl",
  "resumeUrl",
  "companyWebsite",
]

// Avatars may be uploaded from the browser, which sends a small raster data
// URL. SVG is excluded on purpose because it can carry script.
const DATA_IMAGE_PATTERN =
  /^data:image\/(?:png|jpe?g|webp);base64,[a-z0-9+/=]+$/i
const IMAGE_DATA_LIMIT = 800_000

function readString(value) {
  return typeof value === "string" ? value : ""
}

/** Returns a safe http(s) URL, "" for an empty field, or null when invalid. */
function readUrl(value) {
  const trimmed = value.trim()
  if (!trimmed) return ""

  try {
    const url = new URL(trimmed)
    if (url.protocol !== "https:" && url.protocol !== "http:") return null
    return url.toString().slice(0, PROFILE_LIMITS.image)
  } catch {
    return null
  }
}

/** An http(s) URL or a small raster data URL for the avatar. */
function readImage(value) {
  const trimmed = value.trim()
  if (!trimmed) return ""

  if (trimmed.startsWith("data:")) {
    if (trimmed.length > IMAGE_DATA_LIMIT) return null

    return DATA_IMAGE_PATTERN.test(trimmed) ? trimmed : null
  }

  return readUrl(trimmed)
}

/** "React, Node.js" -> "React, Node.js" with no blanks or duplicates. */
function readSkills(value) {
  const seen = new Set()

  return String(value)
    .split(",")
    .map((skill) => skill.trim().slice(0, 40))
    .filter((skill) => {
      if (!skill) return false

      const key = skill.toLowerCase()
      if (seen.has(key)) return false

      seen.add(key)
      return true
    })
    .slice(0, 20)
    .join(", ")
    .slice(0, PROFILE_LIMITS.skills)
}

/** The signed-in user's own profile. */
function publicProfile(user) {
  return {
    id: String(user._id ?? ""),
    name: readString(user.name),
    email: readString(user.email),
    role: normalizeRole(user.role),
    image: readString(user.image),
    headline: readString(user.headline),
    phone: readString(user.phone),
    location: readString(user.location),
    bio: readString(user.bio),
    skills: readString(user.skills),
    portfolioUrl: readString(user.portfolioUrl),
    linkedinUrl: readString(user.linkedinUrl),
    githubUrl: readString(user.githubUrl),
    resumeUrl: readString(user.resumeUrl),
    companyName: readString(user.companyName),
    companyWebsite: readString(user.companyWebsite),
    companySize: readString(user.companySize),
    industry: readString(user.industry),
  }
}

export function userRoutes(app) {
  // The signed-in user's profile. "me" is resolved from the session, never
  // from the URL, so a user can only read their own record.
  app.get("/users/me/profile", requireAuth, async (req, res) => {
    try {
      res.send(publicProfile(req.auth.rawUser))
    } catch (error) {
      res.status(500).send({ message: "Failed to read your profile" })
    }
  })

  // Update the signed-in user's profile (seeker, recruiter, or admin).
  app.patch(
    "/users/me/profile",
    writeLimiter,
    requireAuth,
    requireRole("seeker", "recruiter", "admin"),
    async (req, res) => {
      try {
        const body = req.body ?? {}

        const unknownField = Object.keys(body).find(
          (key) => !PROFILE_KEYS.includes(key)
        )
        if (unknownField) {
          return res.status(400).json({ message: "Invalid request data" })
        }

        const update = {}

        if (Object.hasOwn(body, "name")) {
          const name = readString(body.name).trim()

          if (name.length < 2 || name.length > PROFILE_LIMITS.name) {
            return res.status(400).json({ message: "Please enter your full name" })
          }

          update.name = name
        }

        for (const key of PROFILE_KEYS) {
          // `name` already has its own validation above.
          if (key === "name" || !Object.hasOwn(body, key)) continue

          if (typeof body[key] !== "string") {
            return res.status(400).json({ message: "Invalid request data" })
          }

          if (key === "image") {
            const image = readImage(body[key])

            if (image === null) {
              return res.status(400).json({
                message: "Profile photo must be a PNG, JPG, or WebP image",
              })
            }

            update.image = image
            continue
          }

          if (URL_FIELDS.includes(key)) {
            const url = readUrl(body[key])

            if (url === null) {
              return res
                .status(400)
                .json({ message: "Profile links must start with http:// or https://" })
            }

            update[key] = url
            continue
          }

          if (key === "skills") {
            update.skills = readSkills(body.skills)
            continue
          }

          update[key] = body[key].trim().slice(0, PROFILE_LIMITS[key])
        }

        update.updatedAt = new Date()

        const result = await users.updateOne(
          { _id: req.auth.rawUser._id },
          { $set: update }
        )

        if (result.matchedCount === 0) {
          return res.status(404).json({ message: "User not found" })
        }

        res.send({ ok: true, profile: publicProfile({ ...req.auth.rawUser, ...update }) })
      } catch (error) {
        res.status(500).send({ message: "Failed to update your profile" })
      }
    }
  )

  app.get("/users", requireAuth, requireRole("admin"), async (req, res) => {
    try {
      const result = await users
        .find(
          {},
          {
            // Never send password, accounts or tokens to the browser.
            projection: {
              name: 1,
              email: 1,
              role: 1,
              premium: 1,
              emailVerified: 1,
              banned: 1,
              createdAt: 1,
            },
          }
        )
        .sort({ createdAt: -1 })
        .limit(500)
        .toArray()

      res.send(
        result.map((user) => ({
          ...user,
          id: user._id.toString(),
          role: normalizeRole(user.role),
        }))
      )
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch users" })
    }
  })

  app.get("/users/:id/premium", requireAuth, async (req, res) => {
    try {
      const id = toObjectId(req.params.id)
      if (!id) return res.status(400).json({ message: "Invalid user id" })

      // A user may read their own plan; admins may read anyone's.
      if (req.auth.user.role !== "admin" && req.auth.user.id !== id.toString()) {
        return res
          .status(403)
          .json({ message: "You are not allowed to do this" })
      }

      const user = await users.findOne({ _id: id }, { projection: { premium: 1 } })
      if (!user) return res.status(404).json({ message: "User not found" })

      res.send({ premium: user.premium === true })
    } catch (error) {
      res.status(500).send({ message: "Failed to read the subscription" })
    }
  })

  app.patch(
    "/users/:id/role",
    requireAuth,
    requireRole("admin"),
    async (req, res) => {
      try {
        const id = toObjectId(req.params.id)
        if (!id) return res.status(400).json({ message: "Invalid user id" })

        const role = req.body?.role
        if (!ROLES.includes(role)) {
          return res.status(400).json({ message: "Invalid role" })
        }

        // An admin must not remove their own last admin access by accident.
        if (id.toString() === req.auth.user.id && role !== "admin") {
          return res
            .status(400)
            .json({ message: "You cannot remove your own admin role" })
        }

        const result = await users.updateOne({ _id: id }, { $set: { role } })

        if (result.matchedCount === 0) {
          return res.status(404).json({ message: "User not found" })
        }

        res.send({
          acknowledged: result.acknowledged,
          matchedCount: result.matchedCount,
          modifiedCount: result.modifiedCount,
        })
      } catch (error) {
        res.status(500).send({ message: "Failed to update the role" })
      }
    }
  )
}
