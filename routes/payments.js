import { ObjectId } from "mongodb"
import Stripe from "stripe"

import {
  FREE_APPLICATION_LIMIT,
  FREE_SAVEDJOBS_LIMITE,
  STRIPE_SECRET_KEY,
} from "../config.js"
import { applications, payments, savedJobs, users } from "../db.js"
import { requireAuth, requireRole } from "../middleware/auth.js"
import { writeLimiter } from "../middleware/rate-limit.js"

/* -------------------------------------------------------------------------- */
/* Payment routes (Stripe Checkout verification + billing summary)            */
/* -------------------------------------------------------------------------- */

const stripe = STRIPE_SECRET_KEY ? new Stripe(STRIPE_SECRET_KEY) : null

function toIsoString(value) {
  if (!value) return null

  const date = value instanceof Date ? value : new Date(value)

  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

export function paymentRoutes(app) {
  // The signed-in student's plan, usage, and payment history.
  app.get(
    "/billing/me",
    requireAuth,
    requireRole("seeker"),
    async (req, res) => {
      try {
        const premium = req.auth.rawUser.premium === true

        const [usedApplications, usedSavedJobs, paymentRows] = await Promise.all([
          applications.countDocuments({ userId: req.auth.user.id }),
          savedJobs.countDocuments({ userId: req.auth.user.id }),
          payments
            .find(
              { userId: req.auth.user.id },
              {
                projection: {
                  sessionId: 1,
                  status: 1,
                  payment_status: 1,
                  customer_email: 1,
                  payment_intent: 1,
                  payment_date: 1,
                  amountTotal: 1,
                  currency: 1,
                  plan: 1,
                },
              }
            )
            .sort({ payment_date: -1 })
            .limit(50)
            .toArray(),
        ])

        res.send({
          premium,
          plan: premium ? "Student Pro" : "Free",
          applications: {
            used: usedApplications,
            // `null` means unlimited, so the UI can show "Unlimited".
            limit: premium ? null : FREE_APPLICATION_LIMIT,
          },
          savedJobs: {
            used: usedSavedJobs,
            // `null` means unlimited, so the UI can show "Unlimited".
            limit: premium ? null : FREE_SAVEDJOBS_LIMITE,
          },
          payments: paymentRows.map((payment) => ({
            id: String(payment._id),
            sessionId: typeof payment.sessionId === "string" ? payment.sessionId : "",
            status: typeof payment.status === "string" ? payment.status : "",
            paymentStatus:
              typeof payment.payment_status === "string"
                ? payment.payment_status
                : "",
            email:
              typeof payment.customer_email === "string"
                ? payment.customer_email
                : "",
            plan: typeof payment.plan === "string" ? payment.plan : "Student Pro",
            amount:
              typeof payment.amountTotal === "number"
                ? payment.amountTotal / 100
                : null,
            currency:
              typeof payment.currency === "string"
                ? payment.currency.toUpperCase()
                : "USD",
            date: toIsoString(payment.payment_date),
          })),
        })
      } catch (error) {
        res.status(500).send({ message: "Failed to load your billing details" })
      }
    }
  )

  app.post(
    "/payments/checkout-verify",
    writeLimiter,
    requireAuth,
    async (req, res) => {
      try {
        if (!stripe) {
          return res
            .status(503)
            .json({ success: false, message: "Payments are not configured" })
        }

        const sessionId = req.body?.sessionId
        if (
          typeof sessionId !== "string" ||
          sessionId.trim().length < 10 ||
          sessionId.trim().length > 200
        ) {
          return res
            .status(400)
            .json({ success: false, message: "Invalid request data" })
        }

        const cleanSessionId = sessionId.trim()

        const session = await stripe.checkout.sessions.retrieve(cleanSessionId)

        if (
          session.status !== "complete" ||
          session.payment_status !== "paid"
        ) {
          return res
            .status(400)
            .json({ success: false, message: "Payment verification failed" })
        }

        // The checkout session must belong to the signed-in user.
        if (session.metadata?.userId !== req.auth.user.id) {
          return res
            .status(403)
            .json({ success: false, message: "This payment is not yours" })
        }

        const existingPayment = await payments.findOne({
          sessionId: cleanSessionId,
        })
        if (existingPayment) {
          return res.send({ success: true, alreadyVerified: true })
        }

        const payment = {
          status: session.status,
          sessionId: cleanSessionId,
          payment_status: session.payment_status,
          customer_email: session.customer_details?.email ?? null,
          userId: req.auth.user.id,
          payment_intent: session.payment_intent,
          payment_date: new Date(),
          // Shown in the student's billing history. Older rows may not have
          // these fields, so the UI treats them as optional.
          amountTotal:
            typeof session.amount_total === "number" ? session.amount_total : null,
          currency: session.currency ?? null,
          plan:
            session.metadata?.role === "recruiter"
              ? "Recruiter Pro"
              : "Student Pro",
        }

        const result = await payments.insertOne(payment)

        const updateResult = await users.updateOne(
          { _id: new ObjectId(req.auth.user.id) },
          { $set: { premium: true } }
        )

        res.send({
          success: true,
          result: {
            acknowledged: result.acknowledged,
            insertedId: result.insertedId.toString(),
          },
          updateResult: {
            acknowledged: updateResult.acknowledged,
            matchedCount: updateResult.matchedCount,
            modifiedCount: updateResult.modifiedCount,
          },
        })
      } catch (error) {
        res
          .status(500)
          .send({ success: false, message: "Could not verify the payment" })
      }
    }
  )
}
