import assert from "node:assert/strict"
import { beforeEach, describe, mock, test } from "node:test"
import { REVIEW_SCHEMA, buildReviewPrompt, reviewProperty, toReviewListing } from "./property_review.js"
import { REVIEW_MAX_PHOTOS } from "./review_model.js"

const property = {
    name: { mk: "Се продава стан", en: "Flat for sale", sq: "x", tr: "x" },
    description: { mk: "<p>Стан во Центар.</p>", en: "<p>Flat.</p>" },
    type: "flat",
    listingType: "for_sale",
    priceUnit: "TOTAL",
    price: 2000,
    size: 100,
    district: "Центар",
    address: "Партизанска 1",
    latitude: 41.99,
    longitude: 21.43,
    country: "macedonia",
    attributes: { elevator: true },
    hasApproximatePrice: false,
    inDevelopment: false,
    propertyLocation: { name: "Центар", parent: { name: "Скопје" } },
    subcategory: { value: "STUDIO" },
    photos: [],
}
const output = {
    price: { verdict: "ok", reason: "" },
    relevance: { isRealListing: true, spam: false, reason: "" },
    photos: { issues: [] },
    consistency: { typeMatches: true, listingTypeMatches: true, locationMatches: true, sizePlausible: true },
    confidence: 0.97,
}
const urls = count => Array.from({ length: count }, (_, i) => `https://cdn.example.test/${i}.webp`)
const generating = () => {
    const calls = []
    const generate = async options => {
        calls.push(options)
        return { output }
    }
    return { generate, calls }
}

beforeEach(() => {
    mock.restoreAll()
})

describe("toReviewListing", () => {
    test("reads the stored row: mk text, location path, subtype", () => {
        assert.deepEqual(toReviewListing(property), {
            title: "Се продава стан",
            description: "<p>Стан во Центар.</p>",
            type: "flat",
            propertySubType: "STUDIO",
            listingType: "for_sale",
            priceUnit: "TOTAL",
            price: 2000,
            size: 100,
            city: "Скопје-Центар",
            district: "Центар",
            address: "Партизанска 1",
            latitude: 41.99,
            longitude: 21.43,
            country: "macedonia",
            attributes: { elevator: true },
            hasApproximatePrice: false,
            inDevelopment: false,
        })
    })
})

describe("buildReviewPrompt", () => {
    test("includes price, priceUnit, size and listingType", () => {
        const prompt = buildReviewPrompt(toReviewListing(property))
        for (const part of ['"price": 2000', '"priceUnit": "TOTAL"', '"size": 100', '"listingType": "for_sale"']) {
            assert.ok(prompt.includes(part), part)
        }
    })
})

describe("REVIEW_SCHEMA", () => {
    test("accepts a full answer and rejects a confidence outside 0-1 or an unknown verdict", () => {
        assert.equal(REVIEW_SCHEMA.safeParse(output).success, true)
        assert.equal(REVIEW_SCHEMA.safeParse({ ...output, confidence: 1.2 }).success, false)
        assert.equal(REVIEW_SCHEMA.safeParse({ ...output, price: { verdict: "fine", reason: "" } }).success, false)
    })
})

describe("reviewProperty", () => {
    test("passes at most REVIEW_MAX_PHOTOS images to gpt-6.1-terra with medium reasoning effort and no temperature", async () => {
        const { generate, calls } = generating()
        const result = await reviewProperty(
            { listing: toReviewListing(property), photoUrls: urls(REVIEW_MAX_PHOTOS + 2) },
            { distinctId: "system" },
            { generate }
        )

        assert.deepEqual(result, output)
        const [options] = calls
        const [message] = options.messages
        assert.equal(options.messages.length, 1)
        assert.equal(message.role, "user")
        const images = message.content.filter(part => part.type === "image")
        assert.equal(images.length, REVIEW_MAX_PHOTOS)
        assert.equal(String(images[0].image), "https://cdn.example.test/0.webp")
        assert.ok(message.content.some(part => part.type === "text" && part.text.includes('"price": 2000')))
        assert.equal(options.model.modelId, "gpt-6.1-terra")
        assert.equal(options.providerOptions.openai.reasoningEffort, "medium")
        assert.equal("temperature" in options, false)
        assert.ok(options.abortSignal instanceof AbortSignal)
    })

    test("rethrows generate errors and logs no listing text", async () => {
        const logged = mock.method(console, "error", () => {})
        const failure = Object.assign(new Error("Стан во Центар"), { name: "APICallError", statusCode: 500 })

        await assert.rejects(
            reviewProperty(
                { listing: toReviewListing(property), photoUrls: [] },
                {},
                {
                    generate: async () => {
                        throw failure
                    },
                }
            ),
            error => error === failure
        )

        assert.equal(logged.mock.calls.length, 1)
        assert.deepEqual(logged.mock.calls[0].arguments[1], { name: "APICallError", statusCode: 500 })
        assert.equal(JSON.stringify(logged.mock.calls[0].arguments).includes("Стан"), false)
    })
})
