import { IMOTKO_SELLER_AGENCY_ID, isImotkoSellerId } from "#config/imotkoSeller.config.js"
import { contentBaselineMs } from "#shared/ai/content_revision.js"

export const SWEEP_JOB_NAME = "sweep"

const SWEEP_SCHEDULER_ID = "property-ai-sweep"
const SWEEP_EVERY_MS = 900000
const STUCK_AFTER_MS = 15 * 60 * 1000
const GIVE_UP_AFTER_MS = 7 * 24 * 60 * 60 * 1000
export const SWEEP_LIMIT = 50

/**
 * Prisma filter for listings the AI step never finished: still PENDING for 15+ minutes (the first job or its
 * retries are not expected to take longer), but younger than 7 days so old failures are not retried forever.
 *
 * SELLER(IMO-11): Imotko's own listings go live before the AI step. The sweep looked only at listings waiting for
 * approval, so when their first job was skipped (a photo rotated meanwhile) or never queued, they stayed in
 * Macedonian for good.
 *
 * @param {Date} now
 * @returns {object}
 */
export const buildSweepWhere = now => ({
    aiStatus: "PENDING",
    OR: [{ status: "PENDING" }, { status: "PUBLISHED", agencyId: IMOTKO_SELLER_AGENCY_ID }],
    updatedAt: recentlyIdle(now),
})

const recentlyIdle = now => ({
    lt: new Date(now.getTime() - STUCK_AFTER_MS),
    gt: new Date(now.getTime() - GIVE_UP_AFTER_MS),
})

/**
 * Prisma filter for listings the review approved that are still PENDING 15+ minutes later: the approval call to the
 * web never landed.
 *
 * @param {Date} now
 * @returns {object}
 */
export const buildApprovalResendWhere = now => ({
    status: "PENDING",
    aiStatus: "DONE",
    aiReview: { path: ["decision"], equals: "approved" },
    updatedAt: recentlyIdle(now),
})

// Content saved after the review (without a new AI run) must not be published on the strength of that review.
const reviewedThisContent = row =>
    Boolean(row.contentUpdatedAt) && row.aiReview?.contentUpdatedAt === row.contentUpdatedAt.toISOString()

/**
 * Re-queues stuck listings. The job id is per baseline, so a listing whose job is still waiting or retrying is
 * ignored by BullMQ. Never queues a Facebook post or photo ordering: the sweep only finishes the AI step. Then
 * re-sends the approvals that never landed.
 *
 * @param {object} deps
 * @param {(query: { where: object, take: number }) => Promise<{ id: string, agencyId?: string | null, updatedAt: Date, contentUpdatedAt?: Date }[]>} deps.findStuck
 * @param {(request: { propertyId: string, baselineUpdatedAt: number, orderPhotos: boolean, review?: false }) => Promise<unknown>} deps.enqueue
 * @param {(query: { where: object, take: number }) =>
 *   Promise<{ id: string, contentUpdatedAt: Date | null, aiReview: object }[]>} [deps.findApprovable]
 * @param {(request: { propertyId: string, contentUpdatedAt: number }) => Promise<string>} [deps.requestApproval]
 * @param {Date} [deps.now]
 * @param {{ info: Function, error: Function }} [deps.logger] - Receives counts, ids and error names only
 * @returns {Promise<number>} Number of jobs queued
 */
export async function runSweep({ findStuck, enqueue, findApprovable, requestApproval, now = new Date(), logger }) {
    const rows = await findStuck({ where: buildSweepWhere(now), take: SWEEP_LIMIT })

    let count = 0
    for (const row of rows) {
        try {
            await enqueue({
                propertyId: row.id,
                baselineUpdatedAt: contentBaselineMs(row),
                orderPhotos: false,
                // SELLER(IMO-11): an admin posted it, so there is nothing to review
                ...(isImotkoSellerId(row.agencyId) ? { review: false } : {}),
            })
            count += 1
        } catch (error) {
            // Name only: the message could carry request data
            logger?.error("property_ai_sweep_enqueue_failed", { propertyId: row.id, errorCode: error?.name || "unknown" })
        }
    }

    let approvals = 0
    if (findApprovable && requestApproval) {
        const approvable = await findApprovable({ where: buildApprovalResendWhere(now), take: SWEEP_LIMIT })
        for (const row of approvable.filter(reviewedThisContent)) {
            try {
                const result = await requestApproval({
                    propertyId: row.id,
                    contentUpdatedAt: row.contentUpdatedAt.getTime(),
                })
                if (result === "approved") approvals += 1
            } catch (error) {
                logger?.error("property_ai_sweep_approval_failed", {
                    propertyId: row.id,
                    errorCode: error?.name || "unknown",
                })
            }
        }
    }

    logger?.info("property_ai_sweep_done", { count, approvals })
    return count
}

/**
 * Registers the repeatable sweep job. Upserting makes every worker start idempotent.
 *
 * @param {{ upsertJobScheduler: Function }} queue
 * @returns {Promise<void>}
 */
export async function scheduleSweep(queue) {
    await queue.upsertJobScheduler(SWEEP_SCHEDULER_ID, { every: SWEEP_EVERY_MS }, { name: SWEEP_JOB_NAME })
}
