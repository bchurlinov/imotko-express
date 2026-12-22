import assert from "node:assert/strict"
import test from "node:test"
import { createReadOnlyDb } from "./read_only_db.js"

test("reads pass through with their arguments and the model as this", async () => {
    const lead = {
        name: "lead",
        async findMany(args) {
            return { args, model: this.name }
        },
    }
    const db = createReadOnlyDb({ lead })
    assert.deepEqual(await db.lead.findMany({ take: 1 }), { args: { take: 1 }, model: "lead" })
})

test("writes are blocked", () => {
    const db = createReadOnlyDb({ lead: { update() {}, deleteMany() {}, create() {}, upsert() {} } })
    for (const method of ["update", "deleteMany", "create", "upsert"]) {
        assert.throws(() => db.lead[method], /read-only/)
    }
})

test("raw SQL, transactions and client extensions are blocked", () => {
    const db = createReadOnlyDb({ $executeRaw() {}, $queryRaw() {}, $transaction() {}, $extends() {} })
    for (const method of ["$executeRaw", "$queryRaw", "$queryRawUnsafe", "$transaction", "$extends"]) {
        assert.throws(() => db[method], /read-only/)
    }
})
