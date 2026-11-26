import { isCurrentRevision } from "#shared/ai/content_revision.js"
import { SWEEP_JOB_NAME } from "./sweep.js"

/**
 * Post-processes one saved property: AI text, optional photo order, optional review of a PENDING listing, one
 * guarded write, then the cache, approval and Facebook follow-ups. Every collaborator is injected so the order of side effects can be tested without
 * Redis, the database or an LLM.
 *
 * The job carries identifiers only; the property is loaded here, so listing text never reaches Redis. Logs hold
 * ids, the job id, the attempt number and error names, never messages or request bodies (an AI SDK error carries
 * the full request). A failed job is logged once by the worker's failed event.
 *
 * @param {object} deps
 * @param {(propertyId: string) => Promise<object | null>} deps.loadProperty
 * @param {(property: object, aiContext: object) => Promise<object>} deps.enrichStored - Text patch, throws on failure
 * @param {(property: object, options: object) => Promise<object[] | null>} deps.orderPhotos - null leaves photos alone
 * @param {(propertyId: string, baselineUpdatedAt: Date, data: object, options?: { pendingOnly: boolean }) =>
 *   Promise<boolean>} deps.writeIfUnchanged
 * @param {(property: object) => object} deps.toFailurePatch
 * @param {(options: { propertyId: string, previousSlug?: string }) => Promise<void>} deps.revalidate
 * @param {(payload: { agencyId: string, propertyId: string }) => Promise<void>} deps.notifyTemplates
 * @param {(payload: { propertyId: string, agencyId: string, revision: number }) => Promise<unknown>} deps.enqueueFacebook
 * @param {(property: object, aiContext: object) => Promise<object>} deps.review - The model's verdicts, throws on failure
 * @param {(input: object) => object} deps.decide - decideReview: the stored aiReview
 * @param {boolean} deps.autoApproveEnabled - Kill switch for publishing
 * @param {(request: { propertyId: string, contentUpdatedAt: number }) => Promise<string>} deps.requestApproval
 * @param {(event: string, properties: object) => void} deps.track - Receives ids and verdicts, never listing text
 * @param {() => Promise<unknown>} [deps.sweep] - Runs the repeatable stuck-listing sweep (a job named "sweep")
 * @param {{ info: Function, error: Function }} deps.logger
 * @returns {(job: import('bullmq').Job) => Promise<void>}
 */
export function createPropertyAiProcessor({
    loadProperty,
    enrichStored,
    orderPhotos,
    writeIfUnchanged,
    toFailurePatch,
    revalidate,
    notifyTemplates,
    enqueueFacebook,
    review,
    decide,
    autoApproveEnabled,
    requestApproval,
    track,
    sweep,
    logger,
}) {
    const log = (level, event, fields) => {
        try {
            logger?.[level]?.(event, fields)
        } catch {
            // Logging must never turn finished work into a retry.
        }
    }

    // The decision judges the stored row at the revision this job processes.
    const decideFor = ({ property, baseline, answer, textOk }) =>
        decide({
            property: { ...property, contentUpdatedAt: baseline },
            review: answer,
            textOk,
            autoApproveEnabled,
        })

    const trackReview = (property, aiReview) => {
        try {
            track("property_auto_review", {
                property_id: property.id,
                is_private: Boolean(property.clientId),
                is_edit: Boolean(property.aiReview),
                decision: aiReview.decision,
                reasons: aiReview.reasons,
                price_verdict: aiReview.price?.verdict ?? null,
                price_changed: Boolean(aiReview.price) && aiReview.price.applied !== property.price,
                confidence: aiReview.confidence ?? null,
            })
        } catch (error) {
            log("error", "property_ai_track_failed", { propertyId: property.id, errorCode: error?.name || "unknown" })
        }
    }

    // Retries are over: record the failure, refresh the caches it changed (a private listing's text is stripped and
    // flagged FAILED), then still queue Facebook. No step may hide the text error the caller is about to rethrow.
    const settleFailure = async ({ property, baseline, shouldReview, queueFacebook }) => {
        const fields = { propertyId: property.id }
        try {
            const failure = toFailurePatch(property)
            const aiReview = shouldReview ? decideFor({ property, baseline, answer: null, textOk: false }) : null
            if (await writeIfUnchanged(property.id, baseline, aiReview ? { ...failure, aiReview } : failure)) {
                if (aiReview) trackReview(property, aiReview)
                await revalidate({ propertyId: property.id })
                await notifyTemplates({ agencyId: property.agencyId, propertyId: property.id })
            }
        } catch (error) {
            log("error", "property_ai_failure_write_failed", { ...fields, errorCode: error?.name || "unknown" })
        }
        try {
            await queueFacebook()
        } catch (error) {
            log("error", "property_ai_facebook_enqueue_failed", { ...fields, errorCode: error?.name || "unknown" })
        }
    }

    return async job => {
        // The repeatable sweep job carries no property: it must never reach the processing steps below
        if (job.name === SWEEP_JOB_NAME) {
            await sweep?.()
            return
        }

        const { propertyId, baselineUpdatedAt, orderPhotos: shouldOrderPhotos, userId, facebookRevision } = job.data
        const attempt = job.attemptsMade + 1
        const isLastAttempt = attempt >= job.opts.attempts
        const jobFields = { jobId: job.id, jobName: job.name, propertyId, attempt }

        log("info", "property_ai_job_started", jobFields)

        const property = await loadProperty(propertyId)
        if (!property || property.status === "DELETED") {
            log("info", "property_ai_job_skipped", { ...jobFields, reason: property ? "deleted" : "missing" })
            return
        }

        // Approval chained a Facebook post to this job; it is queued whether or not the AI step ran or won its write
        const queueFacebook = async () => {
            if (facebookRevision === undefined) return
            await enqueueFacebook({ propertyId, agencyId: property.agencyId, revision: facebookRevision })
        }

        // A newer save (stale) or an earlier attempt of this job (already-written) made the LLM step pointless; a
        // Facebook enqueue that failed after the write is retried from here. The AI write leaves the content revision
        // alone, so an earlier attempt shows as aiStatus DONE: every content save with a review resets it to PENDING.
        // Text-only jobs (backfill) may legitimately run on a DONE row.
        const alreadyWritten = attempt > 1 && job.data.review !== false && property.aiStatus === "DONE"
        const skipReason = !isCurrentRevision(property, baselineUpdatedAt)
            ? "stale"
            : alreadyWritten
              ? "already-written"
              : null
        if (skipReason) {
            log("info", "property_ai_job_skipped", { ...jobFields, reason: skipReason })
            await queueFacebook()
            return
        }

        const baseline = new Date(baselineUpdatedAt)
        const aiContext = { sessionId: `property-${propertyId}`, distinctId: userId ?? "system" }
        // Only a PENDING listing of an agency or a private seller is reviewed; an admin sets other statuses itself.
        const shouldReview =
            job.data.review !== false &&
            property.status === "PENDING" &&
            Boolean(property.agencyId || property.clientId)

        let patch
        let photos
        let answer
        try {
            ;[patch, photos, answer] = await Promise.all([
                enrichStored(property, aiContext),
                orderPhotos(property, { orderPhotos: shouldOrderPhotos, aiContext }),
                // A failed review never fails the job: the listing stays PENDING for the admin
                shouldReview
                    ? Promise.resolve()
                          .then(() => review(property, aiContext))
                          .catch(() => null)
                    : null,
            ])
        } catch (error) {
            // Not logged here: enrichStored logs the sanitized name and status, and the worker logs the failed job
            if (isLastAttempt) await settleFailure({ property, baseline, shouldReview, queueFacebook })
            throw error
        }

        if (Array.isArray(photos)) patch = { ...patch, photos }

        let aiReview = shouldReview ? decideFor({ property, baseline, answer, textOk: true }) : null
        let written = false
        if (aiReview) {
            const price = aiReview.price?.applied
            const reviewed = {
                ...patch,
                aiReview,
                ...(price !== undefined && price !== property.price ? { price } : {}),
            }
            written = await writeIfUnchanged(propertyId, baseline, reviewed, { pendingOnly: true })
            // No longer PENDING (an admin decided during the review): the translation is still saved, nothing else
            if (!written) aiReview = null
        }
        if (!written) written = await writeIfUnchanged(propertyId, baseline, patch)

        if (written) {
            await revalidate({ propertyId, previousSlug: property.slug !== patch.slug ? property.slug : undefined })
            await notifyTemplates({ agencyId: property.agencyId, propertyId })
            if (aiReview?.decision === "approved") {
                await requestApproval({ propertyId, contentUpdatedAt: baselineUpdatedAt })
            }
            if (aiReview) trackReview(property, aiReview)
        } else {
            log("info", "property_ai_job_skipped", { ...jobFields, reason: "guard-lost" })
        }

        await queueFacebook()
    }
}
