import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import prisma from "#database/client.js"
import { isTokenOwner, requireSelfUser } from "./requireSelfUser.js"

const original = prisma.user.findUnique
afterEach(() => {
    prisma.user.findUnique = original
})

const run = async (row, tokenUser) => {
    prisma.user.findUnique = async () => row
    return new Promise(resolve => {
        requireSelfUser({ params: { id: "user_1" }, user: tokenUser }, {}, error => resolve(error?.status ?? "passed"))
    })
}

test("lets the owner through by Supabase link", async () => {
    assert.equal(await run({ supabaseUserId: "sb_1", email: "a@x.mk" }, { id: "sb_1", email: "a@x.mk" }), "passed")
})

test("lets the owner of a not yet linked account through by email, in any case", async () => {
    // /create-user makes rows without a supabaseUserId, so this is the normal state for new app users.
    assert.equal(await run({ supabaseUserId: null, email: "A@x.mk" }, { id: "sb_1", email: "a@X.mk" }), "passed")
})

test("rejects another signed-in user", async () => {
    assert.equal(await run({ supabaseUserId: "sb_1", email: "a@x.mk" }, { id: "sb_2", email: "b@x.mk" }), 403)
    assert.equal(await run({ supabaseUserId: null, email: "a@x.mk" }, { id: "sb_2", email: "b@x.mk" }), 403)
})

test("the email does not count once the account is linked to another login", () => {
    assert.equal(isTokenOwner({ id: "sb_2", email: "a@x.mk" }, { supabaseUserId: "sb_1", email: "a@x.mk" }), false)
})

test("two missing emails are not a match", () => {
    assert.equal(isTokenOwner({ id: "sb_2" }, { supabaseUserId: null, email: null }), false)
})

test("a user that does not exist gets the same answer as someone else's id", async () => {
    assert.equal(await run(null, { id: "sb_1", email: "a@x.mk" }), 403)
})
