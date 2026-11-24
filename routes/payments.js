import { ObjectId } from "mongodb"
import Stripe from "stripe"

import { STRIPE_SECRET_KEY } from "../config.js"
import { payments, users } from "../db.js"
import { requireAuth } from "../middleware/auth.js"
import { writeLimiter } from "../middleware/rate-limit.js"

/* -------------------------------------------------------------------------- */
/* Payment route (Stripe Checkout verification)                               */
/* -------------------------------------------------------------------------- */

const stripe = STRIPE_SECRET_KEY ? new Stripe(STRIPE_SECRET_KEY) : null

export function paymentRoutes(app) {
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
