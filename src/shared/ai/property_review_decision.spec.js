import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { PRICE_SANITY, PRICE_SANITY_PER_SQUARE_METER, decideReview, resolvePrice } from "./property_review_decision.js"
import { REVIEW_MAX_PHOTOS } from "./review_model.js"

const NOW = new Date("2026-11-26T10:00:00.000Z")
const property = (overrides = {}) => ({
    agencyId: "a1",
    agency: { status: "APPROVED" },
    listingType: "for_sale",
    priceUnit: "TOTAL",
    price: 120000,
    size: 100,
    updatedAt: new Date(2000),
    contentUpdatedAt: new Date(1000),
    ...overrides,
})
const review = ({ verdict = "ok", confidence = 0.97, issues = [], relevance = {}, consistency = {} } = {}) => ({
    price: { verdict, reason: "r" },
    relevance: { isRealListing: true, spam: false, reason: "r", ...relevance },
    photos: { issues },
    consistency: {
        typeMatches: true,
        listingTypeMatches: true,
        locationMatches: true,
        sizePlausible: true,
        ...consistency,
    },
    confidence,
})
const decide = ({ listing = {}, answer = {}, textOk = true, autoApproveEnabled = true } = {}) =>
    decideReview({
        property: property(listing),
        review: answer === null ? null : review(answer),
        textOk,
        autoApproveEnabled,
        now: NOW,
    })

const CASES = [
    ["per m² sale", { listing: { price: 2000 }, answer: { verdict: "per_square_meter" } }, "approved", [], 200000],
    [
        "rent already priced per m²",
        {
            listing: { listingType: "for_rent", priceUnit: "PER_SQUARE_METER", price: 12 },
            answer: { verdict: "per_square_meter" },
        },
        "needs_review",
        ["price_unsure"],
        12,
    ],
    [
        "no size",
        { listing: { price: 2000, size: null }, answer: { verdict: "per_square_meter" } },
        "needs_review",
        ["price_unsure"],
        2000,
    ],
    ["nonsense", { listing: { price: 1 }, answer: { verdict: "nonsense" } }, "approved", [], 0],
    ["unsure", { listing: { price: 9500 }, answer: { verdict: "unsure" } }, "needs_review", ["price_unsure"], 9500],
    ["out of range", { listing: { price: 400 } }, "needs_review", ["price_out_of_range"], 400],
    [
        "multiplied out of range keeps the original",
        { listing: { price: 900000 }, answer: { verdict: "per_square_meter" } },
        "needs_review",
        ["price_out_of_range"],
        900000,
    ],
    ["zero", { listing: { price: 0 } }, "approved", [], 0],
    [
        "rent priced per m²",
        { listing: { listingType: "for_rent", priceUnit: "PER_SQUARE_METER", price: 12 } },
        "approved",
        [],
        12,
    ],
    [
        "rent per m² out of range",
        { listing: { listingType: "for_rent", priceUnit: "PER_SQUARE_METER", price: 900 } },
        "needs_review",
        ["price_out_of_range"],
        900,
    ],
    [
        "every photo reviewed",
        { listing: { photos: Array.from({ length: REVIEW_MAX_PHOTOS }, (_, id) => ({ id })) } },
        "approved",
        [],
        120000,
    ],
    [
        "more photos than the review sees",
        { listing: { photos: Array.from({ length: REVIEW_MAX_PHOTOS + 1 }, (_, id) => ({ id })) } },
        "needs_review",
        ["photos_not_all_reviewed"],
        120000,
    ],
    ["low confidence", { answer: { confidence: 0.94 } }, "needs_review", ["low_confidence"], 120000],
    ["threshold", { answer: { confidence: 0.95 } }, "approved", [], 120000],
    [
        "photos",
        { answer: { issues: ["not_property", "unrelated", "not_property"] } },
        "needs_review",
        ["photo_not_property", "photo_unrelated"],
        120000,
    ],
    [
        "relevance and consistency",
        {
            answer: {
                relevance: { isRealListing: false, spam: true },
                consistency: {
                    typeMatches: false,
                    listingTypeMatches: false,
                    locationMatches: false,
                    sizePlausible: false,
                },
            },
        },
        "needs_review",
        ["not_real_listing", "spam", "type_mismatch", "listing_type_mismatch", "location_mismatch", "size_implausible"],
        120000,
    ],
    ["text failed", { textOk: false }, "needs_review", ["text_failed"], 120000],
    ["kill switch", { autoApproveEnabled: false }, "needs_review", ["auto_approve_disabled"], 120000],
    [
        "kill switch with another reason",
        { autoApproveEnabled: false, answer: { confidence: 0.5 } },
        "needs_review",
        ["low_confidence"],
        120000,
    ],
]

describe("decideReview", () => {
    for (const [name, input, decision, reasons, applied] of CASES) {
        test(name, () => {
            const result = decide(input)
            assert.equal(result.decision, decision)
            assert.deepEqual(result.reasons, reasons)
            assert.equal(result.price.applied, applied)
        })
    }

    test("stores the review with the revision it judged", () => {
        assert.deepEqual(decide({ listing: { price: 2000 }, answer: { verdict: "per_square_meter" } }), {
            decision: "approved",
            reasons: [],
            price: { original: 2000, verdict: "per_square_meter", applied: 200000 },
            confidence: 0.97,
            model: "gpt-6.1-terra",
            reviewedAt: NOW.toISOString(),
            contentUpdatedAt: new Date(1000).toISOString(),
        })
    })

    test("no review is a failed decision", () => {
        const failed = decide({ answer: null })
        assert.equal(failed.decision, "failed")
        assert.deepEqual(failed.reasons, ["review_failed"])
        assert.equal(failed.price, null)
        assert.equal(failed.confidence, null)
        assert.deepEqual(decide({ answer: null, textOk: false }).reasons, ["text_failed"])
    })
})

describe("agency approval", () => {
    // Signing up an agency creates an active member at once; until an admin approves the agency nothing auto-publishes.
    test("an agency that is not approved keeps its listing for the admin", () => {
        for (const agency of [{ status: "PENDING" }, { status: "DECLINED" }, null]) {
            const result = decide({ listing: { agency } })
            assert.equal(result.decision, "needs_review")
            assert.deepEqual(result.reasons, ["agency_not_approved"])
        }
    })

    test("a private seller's listing has no agency to approve", () => {
        const result = decide({ listing: { agencyId: null, agency: null, clientId: "c1" } })
        assert.equal(result.decision, "approved")
    })
})

describe("a lister who puts a corrected price back", () => {
    const corrected = { price: { original: 1800, verdict: "per_square_meter", applied: 21600 } }
    const again = { listing: { price: 1800, size: 12, aiReview: corrected }, answer: { verdict: "per_square_meter" } }

    test("keeps their price and leaves it for the admin", () => {
        const result = decide(again)
        assert.equal(result.decision, "needs_review")
        assert.deepEqual(result.reasons, ["price_unsure"])
        assert.deepEqual(result.price, { original: 1800, verdict: "per_square_meter", applied: 1800, restored: true })
    })

    test("is remembered on later saves and through a failed review", () => {
        const second = decide(again)
        const third = decide({ ...again, listing: { ...again.listing, aiReview: second } })
        assert.equal(third.price.applied, 1800)

        const failed = decide({ ...again, listing: { ...again.listing, aiReview: second }, answer: null })
        const fourth = decide({ ...again, listing: { ...again.listing, aiReview: failed } })
        assert.equal(fourth.price.applied, 1800)
    })

    test("a removed price put back is kept too", () => {
        const result = decide({
            listing: { price: 1, aiReview: { price: { original: 1, verdict: "nonsense", applied: 0 } } },
            answer: { verdict: "nonsense" },
        })
        assert.equal(result.price.applied, 1)
        assert.equal(result.decision, "needs_review")
    })

    test("publishes when the review now finds the price believable", () => {
        const result = decide({ listing: { price: 1800, size: 12, aiReview: corrected } })
        assert.equal(result.decision, "approved")
        assert.equal(result.price.applied, 1800)
    })

    test("a different new price is corrected as usual", () => {
        const result = decide({
            listing: { price: 2000, aiReview: corrected },
            answer: { verdict: "per_square_meter" },
        })
        assert.equal(result.price.applied, 200000)
    })
})

describe("resolvePrice", () => {
    const base = { price: 2000, priceUnit: "TOTAL", listingType: "for_sale", size: 100 }

    test("multiplies only a total price with a size, and rounds", () => {
        assert.deepEqual(resolvePrice({ ...base, price: 10, size: 55.55, verdict: "per_square_meter" }), {
            applied: 556,
            unsure: false,
        })
        assert.deepEqual(resolvePrice({ ...base, size: 0, verdict: "per_square_meter" }), {
            applied: 2000,
            unsure: true,
        })
        // A missing unit means the listing type's default.
        assert.deepEqual(
            resolvePrice({ ...base, priceUnit: null, listingType: "short_term_rent", verdict: "per_square_meter" }),
            { applied: 2000, unsure: true }
        )
    })

    test("an unknown verdict is unsure", () => {
        assert.deepEqual(resolvePrice({ ...base, verdict: "maybe" }), { applied: 2000, unsure: true })
    })

    test("sanity bands", () => {
        assert.deepEqual(PRICE_SANITY, {
            for_sale: [1000, 20000000],
            for_rent: [30, 100000],
            short_term_rent: [5, 5000],
        })
        assert.deepEqual(PRICE_SANITY_PER_SQUARE_METER, [1, 500])
    })
})

test("a listing with pictures that are not our own uploads goes to an admin", () => {
    const input = { property: property(), review: review(), textOk: true, autoApproveEnabled: true, now: NOW }
    assert.equal(decideReview(input).decision, "approved")
    const held = decideReview({ ...input, imagesVerified: false })
    assert.equal(held.decision, "needs_review")
    assert.deepEqual(held.reasons, ["images_not_verified"])
})
