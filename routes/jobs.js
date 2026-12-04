import { FREE_JOB_LIMIT, JOB_TYPES, SALARY_FREQUENCIES } from "../config.js"
import { jobs, savedJobs } from "../db.js"
import {
  escapeRegex,
  isObjectId,
  readTrimmedString,
  toObjectId,
} from "../helpers.js"
import { requireAuth, requireRole } from "../middleware/auth.js"
import { writeLimiter } from "../middleware/rate-limit.js"

/* -------------------------------------------------------------------------- */
/* Job routes                                                                 */
/* -------------------------------------------------------------------------- */

// The fields a browser may send when creating a job. Anything else
// (recruiterId, recruiterEmail, _id, ...) is rejected.
const CREATE_FIELDS = [
  "title",
  "companyName",
  "category",
  "location",
  "deadline",
  "minSalary",
  "maxSalary",
  "salaryFrequency",
  "responsibilities",
  "qualifications",
  "jobType",
  "isRemote",
]

// Public job fields. recruiterEmail and other private data are left out.
export const JOB_FIELDS = {
  title: 1,
  companyName: 1,
  category: 1,
  department: 1,
  location: 1,
  deadline: 1,
  minSalary: 1,
  maxSalary: 1,
  salaryFrequency: 1,
  responsibilities: 1,
  qualifications: 1,
  jobType: 1,
  isRemote: 1,
  recruiterId: 1,
  createdAt: 1,
  updatedAt: 1,
}

/** Validates and normalizes job fields for create (full) or update (partial). */
function validateJobInput(body, existing = null) {
  const isUpdate = existing !== null
  const merged = isUpdate ? { ...existing, ...body } : body

  const title = readTrimmedString(merged.title, 200)
  const companyName = readTrimmedString(merged.companyName, 200)
  const category = readTrimmedString(merged.category, 100)
  const location = readTrimmedString(merged.location, 200)
  const deadline = readTrimmedString(merged.deadline, 40)
  const minSalary = Number(merged.minSalary)
  const maxSalary = Number(merged.maxSalary)
  const responsibilities =
    typeof merged.responsibilities === "string"
      ? merged.responsibilities.trim().slice(0, 5000)
      : ""
  const qualifications =
    typeof merged.qualifications === "string"
      ? merged.qualifications.trim().slice(0, 5000)
      : ""

  if (!title || title.length < 3) {
    return { error: "Title must be at least 3 characters" }
  }

  if (!companyName || !category || !location) {
    return { error: "Company name, category and location are required" }
  }

  if (!deadline || Number.isNaN(new Date(deadline).getTime())) {
    return { error: "Deadline must be a valid date" }
  }

  if (
    !Number.isFinite(minSalary) ||
    !Number.isFinite(maxSalary) ||
    minSalary < 0 ||
    maxSalary < 0
  ) {
    return { error: "Salaries must be valid numbers" }
  }

  if (maxSalary < minSalary) {
    return { error: "Maximum salary must be at least the minimum salary" }
  }

  if (!SALARY_FREQUENCIES.includes(merged.salaryFrequency)) {
    return { error: "Invalid salary frequency" }
  }

  if (!JOB_TYPES.includes(merged.jobType)) {
    return { error: "Invalid job type" }
  }

  const normalized = {
    title,
    companyName,
    category,
    location,
    deadline,
    minSalary,
    maxSalary,
    salaryFrequency: merged.salaryFrequency,
    responsibilities,
    qualifications,
    jobType: merged.jobType,
    isRemote: merged.isRemote === true,
  }

  if (!isUpdate) {
    return { data: normalized }
  }

  // Only include fields that were sent in the PATCH body.
  const patch = {}
  for (const key of Object.keys(body)) {
    patch[key] = normalized[key]
  }
  return { data: patch }
}

export function jobRoutes(app) {
  // Public job search with simple filters.
  app.get("/jobs", async (req, res) => {
    try {
      const query = {}

      const jobType = readTrimmedString(req.query.jobType, 40)
      if (jobType) {
        query.jobType = { $regex: `^${escapeRegex(jobType)}$`, $options: "i" }
      }

      const category = readTrimmedString(req.query.category, 100)
      if (category) {
        query.category = { $regex: `^${escapeRegex(category)}$`, $options: "i" }
      }

      if (req.query.isRemote === "true") query.isRemote = true
      if (req.query.isRemote === "false") query.isRemote = false

      const recruiterId = readTrimmedString(req.query.recruiterId, 64)
      if (recruiterId) {
        if (!isObjectId(recruiterId)) {
          return res.status(400).json({ message: "Invalid recruiter id" })
        }
        query.recruiterId = recruiterId
      } else {
        // Public listings only show jobs an admin has approved. Seeded jobs
        // without a recruiter were live before moderation existed, so they
        // stay visible until someone gives them an explicit status.
        query.$and = [
          {
            $or: [
              { approvalStatus: "approved" },
              {
                approvalStatus: { $exists: false },
                $or: [
                  { recruiterId: { $exists: false } },
                  { recruiterId: null },
                  { recruiterId: "" },
                ],
              },
            ],
          },
        ]
      }

      const search = readTrimmedString(req.query.search, 100)
      if (search) {
        const safeSearch = escapeRegex(search)
        query.$or = [
          { title: { $regex: safeSearch, $options: "i" } },
          { companyName: { $regex: safeSearch, $options: "i" } },
          { responsibilities: { $regex: safeSearch, $options: "i" } },
          { qualifications: { $regex: safeSearch, $options: "i" } },
        ]
      }

      const result = await jobs
        .find(query, { projection: JOB_FIELDS })
        .sort({ createdAt: -1 })
        .limit(200)
        .toArray()

      res.send(result)
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch jobs" })
    }
  })

  // Must come before "/jobs/:id", otherwise "count" is treated as an id.
  app.get(
    "/jobs/count",
    requireAuth,
    requireRole("recruiter", "admin"),
    async (req, res) => {
      try {
        const query = {}

        if (req.auth.user.role === "admin") {
          const recruiterId = readTrimmedString(req.query.recruiterId, 64)
          if (recruiterId) {
            if (!isObjectId(recruiterId)) {
              return res.status(400).json({ message: "Invalid recruiter id" })
            }
            query.recruiterId = recruiterId
          }
        } else {
          // Recruiters only ever count their own jobs.
          query.recruiterId = req.auth.user.id
        }

        const count = await jobs.countDocuments(query)
        res.send({ count })
      } catch (error) {
        res.status(500).send({ message: "Failed to count jobs" })
      }
    }
  )

  app.get("/jobs/:id", async (req, res) => {
    try {
      const id = toObjectId(req.params.id)
      if (!id) return res.status(400).json({ message: "Invalid job id" })

      const job = await jobs.findOne({ _id: id }, { projection: JOB_FIELDS })
      if (!job) return res.status(404).json({ message: "Job not found" })

      res.send(job)
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch the job" })
    }
  })

  app.post(
    "/jobs",
    writeLimiter,
    requireAuth,
    requireRole("recruiter"),
    async (req, res) => {
      try {
        const body = req.body ?? {}

        const unknownField = Object.keys(body).find(
          (key) => !CREATE_FIELDS.includes(key)
        )
        if (unknownField) {
          return res.status(400).json({ message: "Invalid request data" })
        }

        const validated = validateJobInput(body)
        if (validated.error) {
          return res.status(400).json({ message: validated.error })
        }

        // Free recruiters can post a limited number of jobs.
        if (!req.auth.user.premium) {
          const existing = await jobs.countDocuments({
            recruiterId: req.auth.user.id,
          })

          if (existing >= FREE_JOB_LIMIT) {
            return res.status(403).json({
              message: "Free accounts can post up to 2 jobs. Upgrade to add more.",
            })
          }
        }

        const job = {
          ...validated.data,
          // Ownership always comes from the verified session.
          recruiterId: req.auth.user.id,
          recruiterEmail: req.auth.user.email,
          // New recruiter posts wait for an admin decision before they appear
          // in the public job board.
          approvalStatus: "pending",
          createdAt: new Date().toISOString(),
        }

        const result = await jobs.insertOne(job)

        res.status(201).send({
          acknowledged: result.acknowledged,
          insertedId: result.insertedId.toString(),
        })
      } catch (error) {
        res.status(500).send({ message: "Failed to create the job" })
      }
    }
  )

  const updateJobHandler = async (req, res) => {
    try {
      const id = toObjectId(req.params.id)
      if (!id) return res.status(400).json({ message: "Invalid job id" })

      const body = req.body ?? {}
      const keys = Object.keys(body)

      if (keys.length === 0) {
        return res.status(400).json({ message: "No fields to update" })
      }

      const unknownField = keys.find((key) => !CREATE_FIELDS.includes(key))
      if (unknownField) {
        return res.status(400).json({ message: "Invalid request data" })
      }

      const ownershipQuery =
        req.auth.user.role === "admin"
          ? { _id: id }
          : { _id: id, recruiterId: req.auth.user.id }

      const existing = await jobs.findOne(ownershipQuery)
      if (!existing) {
        return res.status(404).json({ message: "Job not found" })
      }

      const validated = validateJobInput(body, existing)
      if (validated.error) {
        return res.status(400).json({ message: validated.error })
      }

      const updatedAt = new Date().toISOString()
      const updateDoc = { ...validated.data, updatedAt }

      const result = await jobs.updateOne(ownershipQuery, { $set: updateDoc })

      const updatedJob = await jobs.findOne(
        { _id: id },
        { projection: JOB_FIELDS }
      )

      res.send({
        acknowledged: result.acknowledged,
        matchedCount: result.matchedCount,
        modifiedCount: result.modifiedCount,
        job: updatedJob,
      })
    } catch (error) {
      res.status(500).send({ message: "Failed to update the job" })
    }
  }

  app.patch(
    "/jobs/:id",
    writeLimiter,
    requireAuth,
    requireRole("recruiter", "admin"),
    updateJobHandler
  )

  app.put(
    "/jobs/:id",
    writeLimiter,
    requireAuth,
    requireRole("recruiter", "admin"),
    updateJobHandler
  )

  app.delete(
    "/jobs/:id",
    writeLimiter,
    requireAuth,
    requireRole("recruiter", "admin"),
    async (req, res) => {
      try {
        const id = toObjectId(req.params.id)
        if (!id) return res.status(400).json({ message: "Invalid job id" })

        // A recruiter's ownership is part of the query, so someone else's job
        // simply does not match. Admins can delete any job.
        const query =
          req.auth.user.role === "admin"
            ? { _id: id }
            : { _id: id, recruiterId: req.auth.user.id }

        const result = await jobs.deleteOne(query)

        if (result.deletedCount === 0) {
          return res.status(404).json({ message: "Job not found" })
        }

        await savedJobs.deleteMany({ jobId: id.toString() })

        res.send({
          acknowledged: result.acknowledged,
          deletedCount: result.deletedCount,
        })
      } catch (error) {
        res.status(500).send({ message: "Failed to delete the job" })
      }
    }
  )
}
