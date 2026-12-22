import assert from "node:assert/strict"
import test from "node:test"
import { areImagesVerified } from "./image_integrity.js"

const base = "https://fztyilnlnircvjhsfoyu.supabase.co/storage/v1/object/public/imotko-prod/uploads/user-1/img/v1"
const sizes = { small: `${base}/small.webp`, medium: `${base}/medium.webp`, large: `${base}/large.webp` }
const withSizes = extra => ({ photos: [{ id: "img", sizes: { ...sizes, ...extra } }] })

test("normal uploads, older S3 photos and listings without photos pass", () => {
    assert.equal(areImagesVerified(withSizes()), true)
    assert.equal(areImagesVerified({ photos: [], propertyPlan: null }), true)
    assert.equal(areImagesVerified({ photos: null, propertyPlan: {} }), true)
    assert.equal(areImagesVerified({ ...withSizes(), propertyPlan: [{ sizes }] }), true)
    const old = "https://imotko-destination-bucket.s3.eu-north-1.amazonaws.com"
    assert.equal(
        areImagesVerified({ photos: [{ sizes: { medium: `${old}/a-m.jpg`, large: `${old}/b-l.jpg` } }] }),
        true
    )
})

test("photos from before the uploads/ layout pass", () => {
    const old = "https://oemjvahdgigmzhfklwxu.supabase.co/storage/v1/object/public/imotko-prod/9782afbe"
    assert.equal(areImagesVerified({ photos: [{ sizes: { medium: `${old}/m.jpg`, large: `${old}/l.jpg` } }] }), true)
})

test("a size on another website does not pass", () => {
    assert.equal(areImagesVerified(withSizes({ small: "https://evil.example/x.jpg" })), false)
    const lookalike = "https://evil.example/storage/v1/object/public/imotko-prod/uploads/user-1/img/v1/small.webp"
    assert.equal(areImagesVerified(withSizes({ small: lookalike })), false)
    assert.equal(areImagesVerified(withSizes({ small: sizes.small.replace("https:", "http:") })), false)
})

test("sizes from two different uploads do not pass", () => {
    assert.equal(areImagesVerified(withSizes({ large: sizes.large.replace("/v1/large", "/v2/large") })), false)
    assert.equal(areImagesVerified(withSizes({ large: `${base}/../v2/large.webp` })), false)
})

test("a photo without a URL does not pass", () => {
    assert.equal(areImagesVerified({ photos: [{ id: "img" }] }), false)
    assert.equal(areImagesVerified({ photos: [{ id: "img", sizes: {} }, null] }), false)
})

test("floor plans are checked too", () => {
    const plan = { sizes: { medium: "https://evil.example/plan.jpg" } }
    assert.equal(areImagesVerified({ ...withSizes(), propertyPlan: [plan] }), false)
    assert.equal(areImagesVerified({ ...withSizes(), propertyPlan: plan }), false)
})
