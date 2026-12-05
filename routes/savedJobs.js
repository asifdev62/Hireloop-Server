import { FREE_SAVEDJOBS_LIMITE } from "../config.js"
import { jobs, savedJobs } from "../db.js"
import { isObjectId, readTrimmedString, toObjectId } from "../helpers.js"
import { requireAuth, requireRole } from "../middleware/auth.js"
import { writeLimiter } from "../middleware/rate-limit.js"
import { JOB_FIELDS } from "./jobs.js"

/* -------------------------------------------------------------------------- */
/* Saved job routes                                                           */
/* -------------------------------------------------------------------------- */

// A browser may only send which job it wants to save. The owner is always
// taken from the verified session.
const CREATE_FIELDS = ["jobId"]

/** The saved job ids for the signed-in seeker. */
async function findSavedJobIds(userId) {
  const rows = await savedJobs
    .find({ userId }, { projection: { jobId: 1 } })
    .sort({ savedAt: -1 })
    .limit(500)
    .toArray()

  return rows
    .map((row) => String(row.jobId ?? ""))
    .filter((jobId) => isObjectId(jobId))
}

export function savedJobRoutes(app) {
  // Save a job. Calling it twice is safe and does not create duplicates.
  app.post(
    "/savedJobs",
    writeLimiter,
    requireAuth,
    requireRole("seeker"),
    async (req, res) => {
      try {
        const body = req.body ?? {}

        const unknownField = Object.keys(body).find(
          (key) => !CREATE_FIELDS.includes(key)
        )
        if (unknownField) {
          return res.status(400).json({ message: "Invalid request data" })
        }

        const jobId = readTrimmedString(body.jobId, 64)
        if (!jobId || !isObjectId(jobId)) {
          return res.status(400).json({ message: "Invalid job id" })
        }

        // Only real jobs can be saved.
        const job = await jobs.findOne(
          { _id: toObjectId(jobId) },
          { projection: { _id: 1 } }
        )
        if (!job) return res.status(404).json({ message: "Job not found" })

        const existing = await savedJobs.findOne({
          userId: req.auth.user.id,
          jobId,
        })

        if (existing) {
          return res.send({
            acknowledged: true,
            alreadySaved: true,
            savedId: existing._id.toString(),
          })
        }

        // Free seekers can save a limited number of jobs. Premium accounts
        // are unlimited. Saving a job they already saved is handled above, so
        // re-saving at the limit still succeeds.
        if (!req.auth.user.premium) {
          const savedCount = await savedJobs.countDocuments({
            userId: req.auth.user.id,
          })

          if (savedCount >= FREE_SAVEDJOBS_LIMITE) {
            return res.status(403).json({
              message: `Free accounts can save up to ${FREE_SAVEDJOBS_LIMITE} jobs. Upgrade to save more.`,
              limit: FREE_SAVEDJOBS_LIMITE,
              upgradeRequired: true,
            })
          }
        }

        const result = await savedJobs.insertOne({
          // Ownership always comes from the verified session.
          userId: req.auth.user.id,
          jobId,
          savedAt: new Date().toISOString(),
        })

        res.status(201).send({
          acknowledged: result.acknowledged,
          alreadySaved: false,
          savedId: result.insertedId.toString(),
        })
      } catch (error) {
        // The unique index caught two simultaneous save requests.
        if (error?.code === 11000) {
          return res.send({ acknowledged: true, alreadySaved: true })
        }

        res.status(500).send({ message: "Failed to save the job" })
      }
    }
  )

  // Must come before "/savedJobs/:jobId".
  app.get(
    "/savedJobs/ids",
    requireAuth,
    requireRole("seeker"),
    async (req, res) => {
      try {
        res.send({ jobIds: await findSavedJobIds(req.auth.user.id) })
      } catch (error) {
        res.status(500).send({ message: "Failed to fetch saved jobs" })
      }
    }
  )

  // The signed-in seeker's saved jobs, with the current job details attached.
  app.get(
    "/savedJobs",
    requireAuth,
    requireRole("seeker"),
    async (req, res) => {
      try {
        const rows = await savedJobs
          .find({ userId: req.auth.user.id })
          .sort({ savedAt: -1 })
          .limit(500)
          .toArray()

        const jobIds = rows
          .map((row) => toObjectId(String(row.jobId ?? "")))
          .filter(Boolean)

        if (jobIds.length === 0) return res.send([])

        const jobList = await jobs
          .find({ _id: { $in: jobIds } }, { projection: JOB_FIELDS })
          .toArray()

        const jobsById = new Map(jobList.map((job) => [job._id.toString(), job]))

        // Keep the newest saved job first and drop rows whose job was deleted.
        const result = rows
          .map((row) => {
            const job = jobsById.get(String(row.jobId))
            return job ? { ...job, savedAt: row.savedAt } : null
          })
          .filter(Boolean)

        res.send(result)
      } catch (error) {
        res.status(500).send({ message: "Failed to fetch saved jobs" })
      }
    }
  )

  // Whether one job is saved by the signed-in seeker.
  app.get(
    "/savedJobs/:jobId",
    requireAuth,
    requireRole("seeker"),
    async (req, res) => {
      try {
        const jobId = readTrimmedString(req.params.jobId, 64)
        if (!jobId || !isObjectId(jobId)) {
          return res.status(400).json({ message: "Invalid job id" })
        }

        const saved = await savedJobs.findOne({
          userId: req.auth.user.id,
          jobId,
        })

        res.send({ saved: Boolean(saved) })
      } catch (error) {
        res.status(500).send({ message: "Failed to check the saved job" })
      }
    }
  )

  // Remove a job from the signed-in seeker's saved list.
  app.delete(
    "/savedJobs/:jobId",
    writeLimiter,
    requireAuth,
    requireRole("seeker"),
    async (req, res) => {
      try {
        const jobId = readTrimmedString(req.params.jobId, 64)
        if (!jobId || !isObjectId(jobId)) {
          return res.status(400).json({ message: "Invalid job id" })
        }

        const result = await savedJobs.deleteOne({
          userId: req.auth.user.id,
          jobId,
        })

        res.send({
          acknowledged: result.acknowledged,
          deletedCount: result.deletedCount,
        })
      } catch (error) {
        res.status(500).send({ message: "Failed to remove the saved job" })
      }
    }
  )
}
