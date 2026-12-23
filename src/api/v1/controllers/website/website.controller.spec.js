import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import prisma from "#database/client.js"
import { getWebsiteAgencyPropertiesController } from "./website.controller.js"

const originals = { findMany: prisma.property.findMany, count: prisma.property.count }
afterEach(() => Object.assign(prisma.property, originals))

const agencyIdsFor = async query => {
    const wheres = []
    prisma.property.findMany = async args => wheres.push(args.where) && []
    prisma.property.count = async args => wheres.push(args.where) && 0
    const res = { status: () => res, json: () => res }
    await getWebsiteAgencyPropertiesController(
        { query, agencyId: "own", agency: { websiteSettings: {} }, capabilities: { shortTermRent: true } },
        res,
        error => {
            throw error
        }
    )
    assert.ok(wheres.length > 0)
    return new Set(wheres.map(where => where.agencyId))
}

test("a website visitor cannot switch to another agency", async () => {
    const f = Buffer.from(JSON.stringify({ agency: "other" })).toString("base64")
    assert.deepEqual(await agencyIdsFor({}), new Set(["own"]))
    assert.deepEqual(await agencyIdsFor({ agency: "other" }), new Set(["own"]))
    assert.deepEqual(await agencyIdsFor({ f }), new Set(["own"]))
})

// The limits of the public list (SECURITY(LIMIT-01)) belong to /api/v1/properties; agency sites show their own listings.
test("agency websites keep 500 full listings per request", async () => {
    const queries = []
    prisma.property.findMany = async args => queries.push(args) && []
    prisma.property.count = async () => 600
    const res = { status: () => res, json: () => res }

    await getWebsiteAgencyPropertiesController(
        { query: { limit: "500" }, agencyId: "own", agency: { websiteSettings: {} }, capabilities: {} },
        res,
        error => {
            throw error
        }
    )

    assert.equal(queries[0].take, 500)
    assert.equal(queries[0].omit.description, undefined)
})
