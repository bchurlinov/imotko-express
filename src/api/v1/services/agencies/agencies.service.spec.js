import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import prisma from "#database/client.js"
import { getAgenciesService, getAgencyService } from "./agencies.service.js"

const originals = { findUnique: prisma.agency.findUnique, findMany: prisma.agency.findMany }
afterEach(() => Object.assign(prisma.agency, originals))

const INTERNAL = ["credits", "plan", "planUntil", "owner", "ownerId", "emailNotificationsEnabled"]

test("public agency reads leave out internal fields but keep what the app shows", async () => {
    const queries = []
    prisma.agency.findUnique = async query => queries.push(query) && { id: "a1" }
    prisma.agency.findMany = async query => queries.push(query) && []
    await getAgencyService("a1")
    await getAgenciesService({})
    for (const { omit } of queries) assert.deepEqual(Object.keys(omit).sort(), [...INTERNAL].sort())
})

test("the list limit has a default and a maximum", async () => {
    const takes = []
    prisma.agency.findMany = async query => takes.push(query.take) && []
    for (const limit of [undefined, "6", "999999", "-5", "abc"]) await getAgenciesService({ limit })
    assert.deepEqual(takes, [50, 6, 200, 50, 50])
})

test("the Imotko seller is not in the agency list, but its own page still opens", async () => {
    let listed
    prisma.agency.findMany = async query => (listed = query) && []
    prisma.agency.findUnique = async () => ({ id: "imotko-seller" })
    await getAgenciesService({})
    assert.ok(listed.where.id.notIn.includes("imotko-seller"))
    assert.ok(listed.where.id.notIn.includes("cms1rl5jy000g04jvt07flhf7"))
    assert.equal((await getAgencyService("imotko-seller")).data.id, "imotko-seller")
})
