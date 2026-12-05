import dotenv from "dotenv"

dotenv.config()

/* -------------------------------------------------------------------------- */
/* Environment values, read once when the server starts.                      */
/* -------------------------------------------------------------------------- */

export const PORT = Number(process.env.PORT || 5000)
export const MONGODB_URL = process.env.MONGODB_URL
export const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY

// Only these browser origins may call this API. Comma separated in .env.
export const ALLOWED_ORIGINS = (
  process.env.FRONTEND_ORIGINS || "http://localhost:3000"
)
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean)

export const ROLES = ["seeker", "recruiter", "admin"]

export const APPLICATION_STATUSES = [
  "Applied",
  "Review",
  "Shortlisted",
  "Interview",
  "Offered",
  "Rejected",
]

export const JOB_TYPES = ["Full-time", "Part-time", "Contract", "Internship"]

export const SALARY_FREQUENCIES = [
  "per hour",
  "per day",
  "per month",
  "per year",
]

// Free accounts have small limits; premium accounts are unlimited.
export const FREE_JOB_LIMIT = 2
export const FREE_APPLICATION_LIMIT = 2
export const FREE_SAVEDJOBS_LIMITE = 5
