import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { getPropertyAiJobId } from "#services/properties/property_ai_queue.service.js"
import { createPropertyAiProcessor } from "./processor.js"
import { SWEEP_JOB_NAME, buildApprovalResendWhere, buildSweepWhere, runSweep, scheduleSweep } from "./sweep.js"

const NOW = new Date("2026-11-04T12:00:00Z")

const makeLogger = () => {
    const logs = []
    return {
        logs,
        info: (event, fields) => logs.push({ level: "info", event, fields }),
        error: (event, fields) => logs.push({ level: "error", event, fields }),
    }
}

describe("sweep", () => {
    test("job name is sweep", () => {
        assert.equal(SWEEP_JOB_NAME, "sweep")
    })

    test("where clause", () => {
        const where = buildSweepWhere(NOW)
        assert.equal(where.aiStatus, "PENDING")
        assert.deepEqual(where.OR, [{ status: "PENDING" }, { status: "PUBLISHED", agencyId: "imotko-seller" }])
        assert.deepEqual(where.updatedAt, {
            lt: new Date("2026-11-04T11:45:00Z"),
            gt: new Date("2026-10-28T12:00:00Z"),
        })
    })

    test("enqueues with the row's updatedAt, orderPhotos false, no facebookRevision", async () => {
        const rows = [
            { id: "p1", updatedAt: new Date("2026-11-04T10:00:00Z") },
            { id: "p2", updatedAt: new Date("2026-11-04T09:00:00Z") },
        ]
        const enqueued = []
        const count = await runSweep({
            findStuck: async () => rows,
            enqueue: async request => {
                enqueued.push(request)
            },
            now: NOW,
        })

        assert.equal(count, 2)
        assert.deepEqual(enqueued, [
            { propertyId: "p1", baselineUpdatedAt: rows[0].updatedAt.getTime(), orderPhotos: false },
            { propertyId: "p2", baselineUpdatedAt: rows[1].updatedAt.getTime(), orderPhotos: false },
        ])
        for (const request of enqueued) {
            assert.equal("facebookRevision" in request, false)
            assert.equal("userId" in request, false)
        }
    })

    test("enqueues the content revision, not a later bump of updatedAt", async () => {
        const rows = [
            { id: "p1", updatedAt: new Date(2000), contentUpdatedAt: new Date(1000) },
        ]
        const enqueued = []
        await runSweep({ findStuck: async () => rows, enqueue: async request => enqueued.push(request), now: NOW })

        assert.deepEqual(enqueued, [{ propertyId: "p1", baselineUpdatedAt: 1000, orderPhotos: false }])
    })

    // SELLER(IMO-11): the admin who posts these listings is also the one who approves them.
    test("finishes the translation of an Imotko listing without a review, as the same job as the first one", async () => {
        const rows = [
            { id: "p1", agencyId: "imotko-seller", updatedAt: new Date(2000), contentUpdatedAt: new Date(1000) },
            { id: "p2", agencyId: "a1", updatedAt: new Date(2000), contentUpdatedAt: new Date(1000) },
        ]
        const enqueued = []
        await runSweep({ findStuck: async () => rows, enqueue: async request => enqueued.push(request), now: NOW })

        assert.deepEqual(enqueued, [
            { propertyId: "p1", baselineUpdatedAt: 1000, orderPhotos: false, review: false },
            { propertyId: "p2", baselineUpdatedAt: 1000, orderPhotos: false },
        ])
        // The website queued the first job with this id. The same id means a job that still waits is not doubled.
        assert.equal(getPropertyAiJobId(enqueued[0]), "property-ai-p1-1000-text")
    })

    test("one failed enqueue does not stop the rest, and the count is what was queued", async () => {
        const logger = makeLogger()
        const rows = ["p1", "p2", "p3"].map(id => ({ id, updatedAt: new Date("2026-11-04T10:00:00Z") }))
        const enqueued = []
        const count = await runSweep({
            findStuck: async () => rows,
            enqueue: async request => {
                if (request.propertyId === "p2") {
                    throw Object.assign(new Error("SECRET-MESSAGE"), { name: "ReplyError" })
                }
                enqueued.push(request.propertyId)
            },
            now: NOW,
            logger,
        })

        assert.equal(count, 2)
        assert.deepEqual(enqueued, ["p1", "p3"])
        const failure = logger.logs.find(entry => entry.event === "property_ai_sweep_enqueue_failed")
        assert.deepEqual(failure.fields, { propertyId: "p2", errorCode: "ReplyError" })
        assert.ok(!JSON.stringify(logger.logs).includes("SECRET-MESSAGE"))
    })

    test("logs only the count", async () => {
        const logger = makeLogger()
        await runSweep({
            findStuck: async () => [{ id: "p1", updatedAt: new Date("2026-11-04T10:00:00Z") }],
            enqueue: async () => {},
            now: NOW,
            logger,
        })
        assert.deepEqual(logger.logs, [
            { level: "info", event: "property_ai_sweep_done", fields: { count: 1, approvals: 0 } },
        ])
    })

    test("findStuck is asked for at most 50 rows", async () => {
        const calls = []
        await runSweep({
            findStuck: async args => {
                calls.push(args)
                return []
            },
            enqueue: async () => {},
            now: NOW,
        })
        assert.deepEqual(calls, [{ where: buildSweepWhere(NOW), take: 50 }])
    })

    test("approval re-send where clause", () => {
        assert.deepEqual(buildApprovalResendWhere(NOW), {
            status: "PENDING",
            aiStatus: "DONE",
            aiReview: { path: ["decision"], equals: "approved" },
            updatedAt: { lt: new Date("2026-11-04T11:45:00Z"), gt: new Date("2026-10-28T12:00:00Z") },
        })
    })

    const approvable = (id, revision, reviewed = revision) => ({
        id,
        contentUpdatedAt: new Date(revision),
        aiReview: { decision: "approved", contentUpdatedAt: new Date(reviewed).toISOString() },
    })
    const resend = async ({ rows, requestApproval, logger }) => {
        const queries = []
        await runSweep({
            findStuck: async () => [],
            enqueue: async () => {},
            findApprovable: async query => {
                queries.push(query)
                return rows
            },
            requestApproval,
            now: NOW,
            logger,
        })
        return queries
    }

    test("re-sends each approval that never landed, with the revision in ms", async () => {
        const logger = makeLogger()
        const sent = []
        const queries = await resend({
            rows: [approvable("p1", 1000), approvable("p2", 2000)],
            requestApproval: async request => {
                sent.push(request)
                return request.propertyId === "p1" ? "failed" : "approved"
            },
            logger,
        })

        assert.deepEqual(queries, [{ where: buildApprovalResendWhere(NOW), take: 50 }])
        assert.deepEqual(sent, [
            { propertyId: "p1", contentUpdatedAt: 1000 },
            { propertyId: "p2", contentUpdatedAt: 2000 },
        ])
        assert.deepEqual(logger.logs.at(-1).fields, { count: 0, approvals: 1 })
    })

    test("never re-sends an approval of other content, or a row without a revision", async () => {
        const sent = []
        await resend({
            rows: [
                // Edited after the review without a new AI run (a rotated photo, an admin save).
                approvable("p1", 5000, 1000),
                { id: "p2", contentUpdatedAt: null, aiReview: { decision: "approved" } },
                approvable("p3", 3000),
            ],
            requestApproval: async request => {
                sent.push(request.propertyId)
                return "approved"
            },
        })

        assert.deepEqual(sent, ["p3"])
    })

    test("a throwing approval request does not stop the rest", async () => {
        const logger = makeLogger()
        const sent = []
        await resend({
            rows: [approvable("p1", 1000), approvable("p2", 2000)],
            requestApproval: async ({ propertyId }) => {
                if (propertyId === "p1") throw Object.assign(new Error("SECRET-MESSAGE"), { name: "FetchError" })
                sent.push(propertyId)
                return "approved"
            },
            logger,
        })

        assert.deepEqual(sent, ["p2"])
        assert.equal(JSON.stringify(logger.logs).includes("SECRET-MESSAGE"), false)
    })

    test("scheduleSweep upserts one repeatable scheduler every 15 minutes", async () => {
        const calls = []
        await scheduleSweep({
            upsertJobScheduler: async (...args) => {
                calls.push(args)
            },
        })
        assert.deepEqual(calls, [["property-ai-sweep", { every: 900000 }, { name: "sweep" }]])
    })

    test("processor routes a sweep job to sweep and never to enrichStored", async () => {
        const calls = []
        const record = name => async () => {
            calls.push(name)
        }
        const processor = createPropertyAiProcessor({
            loadProperty: record("loadProperty"),
            enrichStored: record("enrichStored"),
            orderPhotos: record("orderPhotos"),
            writeIfUnchanged: record("writeIfUnchanged"),
            toFailurePatch: () => ({}),
            revalidate: record("revalidate"),
            notifyTemplates: record("notifyTemplates"),
            enqueueFacebook: record("enqueueFacebook"),
            sweep: record("sweep"),
            logger: makeLogger(),
        })

        await processor({ id: "sweep-1", name: SWEEP_JOB_NAME, attemptsMade: 0, opts: { attempts: 5 }, data: {} })
        assert.deepEqual(calls, ["sweep"])
    })
})
