import rateLimit from "express-rate-limit"

/* -------------------------------------------------------------------------- */
/* Rate limits keep one client from hammering the API.                       */
/* -------------------------------------------------------------------------- */

// Every request.
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Too many requests. Please try again later." },
})

// Stricter limit for POST, PATCH and DELETE.
export const writeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Too many requests. Please try again later." },
})
