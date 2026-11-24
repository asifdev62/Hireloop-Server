import { ROLES } from "../config.js"
import { users } from "../db.js"
import { normalizeRole, toObjectId } from "../helpers.js"
import { requireAuth, requireRole } from "../middleware/auth.js"

/* -------------------------------------------------------------------------- */
/* User routes (mostly admin)                                                 */
/* -------------------------------------------------------------------------- */

export function userRoutes(app) {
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
