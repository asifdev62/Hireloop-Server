import express from "express"
import cors from "cors"
import helmet from "helmet"

import { ALLOWED_ORIGINS, PORT } from "./config.js"
import { client } from "./db.js"
import { requireAuth, requireRole } from "./middleware/auth.js"
import { errorHandler, notFound } from "./middleware/errors.js"
import { apiLimiter, writeLimiter } from "./middleware/rate-limit.js"
import {
  applicationRoutes,
  updateApplicationStatus,
} from "./routes/applications.js"
import { jobRoutes } from "./routes/jobs.js"
import { paymentRoutes } from "./routes/payments.js"
import { savedJobRoutes } from "./routes/savedJobs.js"
import { userRoutes } from "./routes/users.js"

/* -------------------------------------------------------------------------- */
/* Express app                                                                */
/* -------------------------------------------------------------------------- */

const app = express()

// Set this to 1 only when the app runs behind a trusted reverse proxy.
if (process.env.TRUST_PROXY === "1") {
  app.set("trust proxy", 1)
}

app.disable("x-powered-by")

app.use(
  helmet({
    // This service only returns JSON, so a page CSP is not useful here.
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
)

// Only the frontend origins listed in .env may call this API from a browser.
app.use(
  cors({
    origin: ALLOWED_ORIGINS,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    maxAge: 600,
  })
)

// The profile photo is resized in the browser before it is uploaded, so the
// body limit only needs to be large enough for the stored data URL.
app.use(express.json({ limit: "1mb" }))
app.use(apiLimiter)

app.get("/", (req, res) => {
  res.json({ status: "ok", service: "hireloop-api" })
})

// Each file below registers its own routes, so this file stays short.
jobRoutes(app)
userRoutes(app)
applicationRoutes(app)
savedJobRoutes(app)
paymentRoutes(app)

// Older clients use the singular path.
app.patch(
  "/application/:id",
  writeLimiter,
  requireAuth,
  requireRole("recruiter", "admin"),
  updateApplicationStatus
)

app.use(notFound)
app.use(errorHandler)

/* -------------------------------------------------------------------------- */
/* Start the server                                                           */
/* -------------------------------------------------------------------------- */

const server = app.listen(PORT, () => {
  console.log(`hireloop API listening on port ${PORT}`)
})

async function shutdown() {
  server.close(async () => {
    await client.close()
    process.exit(0)
  })
}

process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)
