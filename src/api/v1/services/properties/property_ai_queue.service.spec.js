import assert from "node:assert/strict"
import test from "node:test"
import {
    PROPERTY_AI_JOB_OPTIONS,
    closePropertyAiQueue,
    enqueuePropertyAi,
    getPropertyAiJobId,
    parsePropertyAiRequest,
} from "./property_ai_queue.service.js"
import { PROPERTY_AI_QUEUE_NAME } from "../../../../../workers/property-ai-postprocess/queue_name.js"

const valid = { propertyId: "p1", baselineUpdatedAt: 1788948930000, orderPhotos: true }

test("queue name", () => {
    assert.equal(PROPERTY_AI_QUEUE_NAME, "property-ai-postprocess")
})

test("parse accepts a minimal and a full request", () => {
    assert.deepEqual(parsePropertyAiRequest(valid), valid)
    assert.deepEqual(parsePropertyAiRequest({ ...valid, orderPhotos: false, userId: "u1", facebookRevision: 7 }), {
        ...valid,
        orderPhotos: false,
        userId: "u1",
        facebookRevision: 7,
    })
    assert.deepEqual(parsePropertyAiRequest({ ...valid, propertyId: "  p1  " }), valid)
})

test("parse rejects", () => {
    const invalid = [
        undefined,
        null,
        "string",
        {},
        { ...valid, propertyId: undefined },
        { ...valid, propertyId: "   " },
        { ...valid, propertyId: 5 },
        { ...valid, baselineUpdatedAt: undefined },
        { ...valid, baselineUpdatedAt: 0 },
        { ...valid, baselineUpdatedAt: -1 },
        { ...valid, baselineUpdatedAt: 1.5 },
        { ...valid, baselineUpdatedAt: "1788948930000" },
        { ...valid, baselineUpdatedAt: Number.NaN },
        { ...valid, orderPhotos: undefined },
        { ...valid, orderPhotos: "true" },
        { ...valid, orderPhotos: 1 },
        { ...valid, facebookRevision: 0 },
        { ...valid, facebookRevision: -3 },
        { ...valid, facebookRevision: 1.5 },
        { ...valid, facebookRevision: "5" },
        { ...valid, facebookRevision: null },
    ]
    for (const body of invalid) {
        assert.equal(parsePropertyAiRequest(body), null, JSON.stringify(body))
    }
})

test("parse keeps only known fields", () => {
    const parsed = parsePropertyAiRequest({ ...valid, name: "SECRET", description: "SECRET", extra: { a: 1 } })
    assert.deepEqual(parsed, valid)
    assert.equal("name" in parsed, false)
    assert.equal(JSON.stringify(parsed).includes("SECRET"), false)
})

test("job id", () => {
    assert.equal(getPropertyAiJobId({ propertyId: "p1", baselineUpdatedAt: 5 }), "property-ai-p1-5")
})

test("job options", () => {
    assert.deepEqual(PROPERTY_AI_JOB_OPTIONS, {
        attempts: 5,
        backoff: { type: "exponential", delay: 120000 },
        removeOnComplete: 1000,
        removeOnFail: 5000,
    })
})

test("enqueue uses the job id and an identifiers-only payload", async () => {
    let added
    const job = await enqueuePropertyAi(
        { ...valid, userId: "u1", facebookRevision: 9, name: "SECRET" },
        {
            getQueueImpl: () => ({
                add: async (...args) => {
                    added = args
                    return { id: args[2].jobId }
                },
            }),
        }
    )
    assert.deepEqual(added, [
        "property-ai-postprocess",
        { propertyId: "p1", baselineUpdatedAt: 1788948930000, orderPhotos: true, userId: "u1", facebookRevision: 9 },
        { jobId: "property-ai-p1-1788948930000" },
    ])
    assert.equal(job.id, "property-ai-p1-1788948930000")
    assert.equal(JSON.stringify(added).includes("SECRET"), false)
})

test("enqueue omits absent optional fields from the payload", async () => {
    let payload
    await enqueuePropertyAi(valid, {
        getQueueImpl: () => ({
            add: async (_name, data) => {
                payload = data
                return { id: "x" }
            },
        }),
    })
    assert.deepEqual(payload, valid)
    assert.deepEqual(Object.keys(payload).sort(), ["baselineUpdatedAt", "orderPhotos", "propertyId"])
})

test("enqueue rejects when Redis does not answer within timeoutMs", async () => {
    await assert.rejects(
        enqueuePropertyAi(valid, {
            getQueueImpl: () => ({ add: () => new Promise(() => {}) }),
            timeoutMs: 20,
        }),
        /did not answer within 20ms/
    )
})

test("enqueue passes through a queue rejection", async () => {
    await assert.rejects(
        enqueuePropertyAi(valid, {
            getQueueImpl: () => ({
                add: async () => {
                    throw new Error("Connection is closed.")
                },
            }),
        }),
        /Connection is closed/
    )
})

test("close is a no-op when no queue was opened", async () => {
    await closePropertyAiQueue()
})

test("parse keeps review only when it is false and rejects a non-boolean", () => {
    assert.deepEqual(parsePropertyAiRequest({ ...valid, review: false }), { ...valid, review: false })
    assert.equal("review" in parsePropertyAiRequest(valid), false)
    assert.equal("review" in parsePropertyAiRequest({ ...valid, review: true }), false)
    assert.equal(parsePropertyAiRequest({ ...valid, review: "no" }), null)
    assert.equal(parsePropertyAiRequest({ ...valid, review: null }), null)
})

test("a text-only job has its own job id", () => {
    assert.equal(getPropertyAiJobId({ propertyId: "p", baselineUpdatedAt: 1, review: false }), "property-ai-p-1-text")
    assert.equal(getPropertyAiJobId({ propertyId: "p", baselineUpdatedAt: 1 }), "property-ai-p-1")
    assert.equal(getPropertyAiJobId({ propertyId: "p", baselineUpdatedAt: 1, review: true }), "property-ai-p-1")
})

test("enqueue puts review false in the payload and the job id, and omits it otherwise", async () => {
    const added = []
    const getQueueImpl = () => ({ add: async (...args) => added.push(args) })

    await enqueuePropertyAi({ ...valid, review: false }, { getQueueImpl })
    await enqueuePropertyAi({ ...valid, review: true }, { getQueueImpl })

    assert.equal(added[0][1].review, false)
    assert.equal(added[0][2].jobId, `property-ai-p1-${valid.baselineUpdatedAt}-text`)
    assert.equal("review" in added[1][1], false)
    assert.equal(added[1][2].jobId, `property-ai-p1-${valid.baselineUpdatedAt}`)
})

test("a priority is passed to BullMQ and left out otherwise", async () => {
    const added = []
    const getQueueImpl = () => ({ add: async (...args) => added.push(args) })

    await enqueuePropertyAi({ ...valid, review: false }, { getQueueImpl, priority: 10 })
    await enqueuePropertyAi(valid, { getQueueImpl })

    assert.equal(added[0][2].priority, 10)
    assert.equal("priority" in added[1][2], false)
})
