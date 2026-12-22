import { Router } from "express"
import rateLimit from "express-rate-limit"
import prisma from "#database/client.js"
import { verifySupabaseToken } from "#middlewares/verifySupabaseToken.js"
import { createResolvePropertyWriter } from "#middlewares/resolve_property_writer.js"
import { createPropertyPrefillController } from "#controllers/ai/property_prefill.controller.js"
import { createRateLimitStore, sharedRateLimitOptions } from "#config/rateLimit.config.js"
import { extractPropertyPrefill } from "#shared/ai/property_prefill/extract.js"

const router = Router()

// SECURITY: every call here costs money (it runs the AI model), and the web dashboard's requests skip the global limiter
// because they come from our own server. This caps each account, so one login or a stuck client cannot run up the bill.
// Keyed by the account in the verified token, so colleagues in one office do not share the limit.
const prefillLimiter = rateLimit({
    ...sharedRateLimitOptions,
    windowMs: 15 * 60 * 1000,
    limit: 40,
    keyGenerator: req => `user:${req.user.id}`,
    store: createRateLimitStore("ai-prefill"),
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ data: undefined, code: 429, message: "tooManyAttempts" }),
})

// The LLM is reached only after the token, the DB-resolved actor and the body all pass (spec §3.1).
router.post(
    "/property-prefill",
    verifySupabaseToken,
    prefillLimiter,
    createResolvePropertyWriter({ db: prisma }),
    createPropertyPrefillController({ extract: extractPropertyPrefill })
)

export default router
