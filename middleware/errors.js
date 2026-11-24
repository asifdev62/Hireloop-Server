/* -------------------------------------------------------------------------- */
/* The last two middlewares: unknown routes and uncaught errors.             */
/* -------------------------------------------------------------------------- */

export function notFound(req, res) {
  res.status(404).json({ message: "Not found" })
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error)

  if (error?.type === "entity.too.large") {
    return res.status(413).json({ message: "Request body is too large" })
  }

  const status =
    Number.isInteger(error?.status) && error.status >= 400 && error.status < 600
      ? error.status
      : 500

  // Log the message only. Never log request bodies, tokens or stack traces.
  if (status >= 500) {
    console.error("Unhandled API error:", error?.message ?? "Unknown error")
  }

  res.status(status).json({
    message: status >= 500 ? "Internal server error" : error.message,
  })
}
