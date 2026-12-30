import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { HIDDEN_AGENCY_IDS } from "#config/hiddenAgencies.config.js"
import { IMOTKO_SELLER_AGENCY_ID, NOT_IMOTKO_SELLER, isImotkoSellerId } from "#config/imotkoSeller.config.js"
import { PRIVATE_FIELDS } from "#database/private_fields.js"

test("the migration creates the seller with the id the code uses, and the insert can run twice", () => {
    const sql = readFileSync("prisma/migrations/20261230120000_imotko_seller_listings/migration.sql", "utf8")
    assert.equal(IMOTKO_SELLER_AGENCY_ID, "imotko-seller")
    assert.ok(sql.includes(`'${IMOTKO_SELLER_AGENCY_ID}'`))
    assert.match(sql, /ON CONFLICT \("id"\) DO NOTHING/)
})

test("the seller is visible: hidden agencies lose their listings and chat", () => {
    assert.ok(!HIDDEN_AGENCY_IDS.includes(IMOTKO_SELLER_AGENCY_ID))
    assert.equal(isImotkoSellerId("imotko-seller"), true)
    assert.equal(isImotkoSellerId("a1"), false)
    assert.equal(isImotkoSellerId(null), false)
    assert.deepEqual(NOT_IMOTKO_SELLER, { not: "imotko-seller" })
})

test("the owner link and the internal fields are left out of every read by default", () => {
    assert.deepEqual(PRIVATE_FIELDS.property, { contentUpdatedAt: true, aiReview: true, outreachOwnerId: true })
    assert.deepEqual(PRIVATE_FIELDS.user, {
        accessToken: true,
        refreshToken: true,
        ipAddress: true,
        hashedPassword: true,
    })
})
