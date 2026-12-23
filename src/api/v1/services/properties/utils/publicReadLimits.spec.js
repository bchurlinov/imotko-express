import assert from "node:assert/strict"
import { test } from "node:test"
import { resolvePublicRead, toMapRow } from "./publicReadLimits.js"

const bounds = { north: "42.1", south: "41.9", east: "21.6", west: "21.3" }

test("lists: at most 50 per request and 1,000 results", () => {
    assert.deepEqual(resolvePublicRead({ limit: "15" }), { isMap: false, limit: 15, maxPage: 67 })
    assert.deepEqual(resolvePublicRead({ limit: "50" }), { isMap: false, limit: 50, maxPage: 20 })
    assert.deepEqual(resolvePublicRead({}), { isMap: false, limit: 15, maxPage: 67 })
    assert.deepEqual(resolvePublicRead({ limit: "abc" }), { isMap: false, limit: 15, maxPage: 67 })
})

test("map: bounds, or more than 50 asked for; 300 at most, first page only", () => {
    assert.deepEqual(resolvePublicRead({ ...bounds, limit: "500" }), { isMap: true, limit: 300, maxPage: 1 })
    assert.deepEqual(resolvePublicRead({ ...bounds, limit: "20" }), { isMap: true, limit: 20, maxPage: 1 })
    // The app's map opens without bounds and asks for 300; it does not ask again until the user moves the map.
    assert.deepEqual(resolvePublicRead({ limit: "300" }), { isMap: true, limit: 300, maxPage: 1 })
    assert.equal(resolvePublicRead({ north: "42.1", limit: "15" }).isMap, false)
})

test("map rows keep every field except the description and extra photos", () => {
    const row = { id: "p1", description: { mk: "x" }, photos: [{ id: 1 }, { id: 2 }], price: 5 }
    assert.deepEqual(toMapRow(row), { id: "p1", photos: [{ id: 1 }], price: 5 })
    assert.deepEqual(toMapRow({ id: "p2", photos: null }).photos, [])
})
