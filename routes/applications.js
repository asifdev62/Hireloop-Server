import { ObjectId } from "mongodb"

import {
  APPLICATION_STATUSES,
  FREE_APPLICATION_LIMIT,
} from "../config.js"
import { applications, jobs } from "../db.js"
import {
  isObjectId,
  readTrimmedString,
  toObjectId,
} from "../helpers.js"
import { requireAuth, requireRole } from "../middleware/auth.js"
import { writeLimiter } from "../middleware/rate-limit.js"

/* -------------------------------------------------------------------------- */
/* Application routes                                                         */
/* -------------------------------------------------------------------------- */

// The fields a browser may send when applying. Identity and the job snapshot
// are always taken from the session and the database.
const CREATE_FIELDS = ["jobId", "resumeUrl", "coverLetter", "portfolioUrl"]

/** Returns a safe http(s) URL, or undefined for anything else. */
function readUrl(value) {
  if (typeof value !== "string" || value.length === 0) return undefined

  try {
    const url = new URL(value)
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined
    return url.toString().slice(0, 2048)
  } catch {
    return undefined
  }
}

/** Job ids owned by the signed-in recruiter. */
async function getOwnedJobIds(recruiterId) {
  const ownedJobs = await jobs
    .find({ recruiterId }, { projection: { _id: 1 } })
    .toArray()

  return ownedJobs.map((job) => job._id.toString())
}

/** Seekers see their own rows, recruiters their jobs, admins everything. */
async function buildListQuery(req) {
  const query = {}

  if (req.auth.user.role === "seeker") {
    query.userId = req.auth.user.id
    return { query }
  }

  if (req.auth.user.role === "recruiter") {
    const ownedJobIds = await getOwnedJobIds(req.auth.user.id)

    const jobId = readTrimmedString(req.query.jobId, 64)
    if (jobId) {
      if (!isObjectId(jobId)) return { error: "Invalid job id" }
      if (!ownedJobIds.includes(jobId)) return { notFound: true }
      query.jobId = jobId
      return { query }
    }

    // "?jobIds=a,b" can only narrow the recruiter's own jobs.
    const requestedJobIds =
      typeof req.query.jobIds === "string"
        ? req.query.jobIds.split(",").map((value) => value.trim())
        : []

    const visibleJobIds = requestedJobIds.length
      ? ownedJobIds.filter((id) => requestedJobIds.includes(id))
      : ownedJobIds

    query.jobId = { $in: visibleJobIds }
    return { query }
  }

  // Admin: both filters are optional.
  const applicantId = readTrimmedString(req.query.applicantId, 64)
  if (applicantId) {
    if (!isObjectId(applicantId)) return { error: "Invalid applicant id" }
    query.userId = applicantId
  }

  const jobId = readTrimmedString(req.query.jobId, 64)
  if (jobId) {
    if (!isObjectId(jobId)) return { error: "Invalid job id" }
    query.jobId = jobId
  }

  return { query }
}

export function applicationRoutes(app) {
  app.post(
    "/applications",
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

        const job = await jobs.findOne({ _id: new ObjectId(jobId) })
        if (!job) return res.status(404).json({ message: "Job not found" })

        // A recruiter cannot apply to their own job posting.
        if (job.recruiterId === req.auth.user.id) {
          return res
            .status(403)
            .json({ message: "You cannot apply to your own job" })
        }

        // Free seekers can send a limited number of applications.
        if (!req.auth.user.premium) {
          const count = await applications.countDocuments({
            userId: req.auth.user.id,
          })

          if (count >= FREE_APPLICATION_LIMIT) {
            return res.status(403).json({
              message:
                "Free accounts can send up to 2 applications. Upgrade to apply for more.",
            })
          }
        }

        const alreadyApplied = await applications.findOne({
          userId: req.auth.user.id,
          jobId,
        })

        if (alreadyApplied) {
          return res
            .status(409)
            .json({ message: "You have already applied to this job" })
        }

        const application = {
          // Identity always comes from the verified session.
          userId: req.auth.user.id,
          applicantName: req.auth.user.name,
          applicantEmail: req.auth.user.email,
          // The job snapshot comes from the database, not from the request.
          jobId,
          jobTitle: job.title,
          companyName: job.companyName,
          jobType: job.jobType,
          location: job.location,
          isRemote: job.isRemote === true,
          resumeUrl: readUrl(body.resumeUrl),
          coverLetter:
            typeof body.coverLetter === "string"
              ? body.coverLetter.trim().slice(0, 5000)
              : undefined,
          portfolioUrl: readUrl(body.portfolioUrl),
          status: "Applied",
          appliedAt: new Date().toISOString(),
          archived: false,
        }

        const result = await applications.insertOne(application)

        res.status(201).send({
          acknowledged: result.acknowledged,
          insertedId: result.insertedId.toString(),
        })
      } catch (error) {
        // The unique index caught a duplicate application.
        if (error?.code === 11000) {
          return res
            .status(409)
            .json({ message: "You have already applied to this job" })
        }

        res.status(500).send({ message: "Failed to submit the application" })
      }
    }
  )

  app.get("/applications/count", requireAuth, async (req, res) => {
    try {
      const { query, error, notFound } = await buildListQuery(req)

      if (error) return res.status(400).json({ message: error })
      if (notFound) return res.status(404).json({ message: "Job not found" })

      const count = await applications.countDocuments(query)
      res.send({ count })
    } catch (error) {
      res.status(500).send({ message: "Failed to count applications" })
    }
  })

  app.get("/applications", requireAuth, async (req, res) => {
    try {
      const { query, error, notFound } = await buildListQuery(req)

      if (error) return res.status(400).json({ message: error })
      if (notFound) return res.status(404).json({ message: "Job not found" })

      const result = await applications
        .find(query)
        .sort({ appliedAt: -1 })
        .limit(500)
        .toArray()

      res.send(result)
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch applications" })
    }
  })

  app.patch(
    "/applications/:id",
    writeLimiter,
    requireAuth,
    requireRole("recruiter", "admin"),
    updateApplicationStatus
  )
}

export async function updateApplicationStatus(req, res) {
  try {
    const id = toObjectId(req.params.id)
    if (!id) return res.status(400).json({ message: "Invalid application id" })

    const status = req.body?.status
    if (!APPLICATION_STATUSES.includes(status)) {
      return res.status(400).json({ message: "Invalid application status" })
    }

    const application = await applications.findOne({ _id: id })
    if (!application) {
      return res.status(404).json({ message: "Application not found" })
    }

    if (req.auth.user.role !== "admin") {
      // Only the recruiter who owns the job may move its applications.
      const jobId = toObjectId(String(application.jobId ?? ""))
      if (!jobId) {
        return res.status(404).json({ message: "Application not found" })
      }

      const ownsJob = await jobs.findOne({
        _id: jobId,
        recruiterId: req.auth.user.id,
      })

      if (!ownsJob) {
        return res.status(404).json({ message: "Application not found" })
      }
    }

    const result = await applications.updateOne(
      { _id: id },
      { $set: { status, updatedAt: new Date().toISOString() } }
    )

    res.send({
      acknowledged: result.acknowledged,
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
      status,
    })
  } catch (error) {
    res.status(500).send({ message: "Failed to update the application" })
  }
}
