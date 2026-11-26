// One-off: queue a text-only AI job (no review, no photo order) for published listings that are still untranslated.
// Never writes to Property and never changes status or price; the worker writes the translations. The jobs run
// behind everything else in the queue, so new listings are not delayed.
//   dotenv -e .env.production -- pnpm backfill:translations --dry-run   → prints how many
//   dotenv -e .env.production -- pnpm backfill:translations             → queues them
import { pathToFileURL } from "node:url"
import prisma from "#database/client.js"
import { closePropertyAiQueue, enqueuePropertyAi } from "#services/properties/property_ai_queue.service.js"
import { contentBaselineMs } from "#shared/ai/content_revision.js"

// BullMQ runs jobs without a priority first, so every normal save goes ahead of the backfill.
const BACKFILL_PRIORITY = 10

export const toBackfillRequests = rows =>
    rows.map(row => ({
        propertyId: row.id,
        baselineUpdatedAt: contentBaselineMs(row),
        orderPhotos: false,
        review: false,
    }))

const findUntranslated = () => prisma.$queryRaw`
    SELECT id, "updatedAt", "contentUpdatedAt" FROM "Property"
    WHERE status = 'PUBLISHED' AND ("aiStatus" = 'FAILED' OR name->>'en' = name->>'mk')`

export const runBackfill = async ({
    findRows = findUntranslated,
    enqueue = request => enqueuePropertyAi(request, { priority: BACKFILL_PRIORITY }),
    dryRun,
    log = console.log,
    logError = console.error,
}) => {
    const requests = toBackfillRequests(await findRows())
    if (dryRun) {
        log(String(requests.length))
        return 0
    }

    let count = 0
    for (const request of requests) {
        try {
            await enqueue(request)
            count += 1
        } catch (error) {
            // Id and name only: a Redis error message can carry the connection URL
            logError("Enqueue failed", request.propertyId, error?.name)
        }
    }
    log(`Queued ${count} of ${requests.length}`)
    return count
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        await runBackfill({ dryRun: process.argv.includes("--dry-run") })
    } finally {
        await closePropertyAiQueue()
        await prisma.$disconnect()
    }
}
