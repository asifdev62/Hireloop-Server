import { MongoClient } from "mongodb"

import { MONGODB_URL } from "./config.js"

/* -------------------------------------------------------------------------- */
/* Database connection and collections.                                       */
/* -------------------------------------------------------------------------- */

if (!MONGODB_URL) {
  console.error("Missing MONGODB_URL. Refusing to start.")
  process.exit(1)
}

const client = new MongoClient(MONGODB_URL, { serverSelectionTimeoutMS: 10_000 })

try {
  await client.connect()
  console.log("Connected to MongoDB")
} catch {
  // Never print the connection string or the driver error details.
  console.error("Could not connect to MongoDB. Refusing to start.")
  process.exit(1)
}

const database = client.db("hireloopdb")

export const users = database.collection("user")
export const sessions = database.collection("session")
export const jobs = database.collection("jobs")
export const applications = database.collection("applications")
export const payments = database.collection("payments")
export const savedJobs = database.collection("savedJobs")

export { client }

// One application per user per job, even if two requests race each other.
try {
  await applications.createIndex(
    { userId: 1, jobId: 1 },
    { unique: true, name: "unique_application_per_user_job" }
  )
} catch {
  console.warn(
    "Could not create the unique application index (duplicate rows may exist)."
  )
}

// One saved row per user per job, even if two requests race each other.
try {
  await savedJobs.createIndex(
    { userId: 1, jobId: 1 },
    { unique: true, name: "unique_saved_job_per_user_job" }
  )
} catch {
  console.warn(
    "Could not create the unique saved job index (duplicate rows may exist)."
  )
}
