import { contentBaselineMs } from "./content_revision.js"
import { REVIEW_MAX_PHOTOS, REVIEW_MODEL } from "./review_model.js"
import { getDefaultPriceUnit } from "../property_rules/listing_type_rules.js"

// Plain code between the model's verdicts and the listing: the price to save and whether to publish.
export const AUTO_APPROVE_CONFIDENCE = 0.95

// A published price is 0 ("by agreement") or inside this band.
export const PRICE_SANITY = {
    for_sale: [1000, 20000000],
    for_rent: [30, 100000],
    short_term_rent: [5, 5000],
}
// A rent priced per square metre (the only listing type that allows it) is a few euros, not a monthly total.
export const PRICE_SANITY_PER_SQUARE_METER = [1, 500]

const CONSISTENCY_REASONS = {
    typeMatches: "type_mismatch",
    listingTypeMatches: "listing_type_mismatch",
    locationMatches: "location_mismatch",
    sizePlausible: "size_implausible",
}

export const resolvePrice = ({ price, priceUnit, listingType, size, verdict }) => {
    if (verdict === "ok") return { applied: price, unsure: false }
    if (verdict === "nonsense") return { applied: 0, unsure: false }
    const unit = priceUnit ?? getDefaultPriceUnit(listingType)
    // A rent already priced per square metre must never be multiplied.
    if (verdict === "per_square_meter" && unit === "TOTAL" && size > 0) {
        return { applied: Math.round(price * size), unsure: false }
    }
    return { applied: price, unsure: true }
}

// The band follows the unit the price is in: a per square metre price is only ever multiplied from a TOTAL unit, so
// the stored unit is also the unit of the applied price.
const isSanePrice = (price, { listingType, priceUnit }) => {
    if (price === 0) return true
    const unit = priceUnit ?? getDefaultPriceUnit(listingType)
    const band = unit === "PER_SQUARE_METER" ? PRICE_SANITY_PER_SQUARE_METER : PRICE_SANITY[listingType]
    return Boolean(band) && price >= band[0] && price <= band[1]
}

// The last review changed the price (or already saw the lister put it back) and the lister saved the submitted
// price again: they meant it, so it is not changed a second time.
const isPriceRestored = ({ price, aiReview }) => {
    const previous = aiReview?.price
    if (!previous || previous.original !== price) return false
    return previous.applied !== previous.original || previous.restored === true
}

// `review` is null when the review call (or the text step before it) failed.
export const decideReview = ({
    property,
    review,
    textOk,
    autoApproveEnabled,
    imagesVerified = true,
    now = new Date(),
}) => {
    const record = {
        model: REVIEW_MODEL,
        reviewedAt: now.toISOString(),
        contentUpdatedAt: new Date(contentBaselineMs(property)).toISOString(),
    }
    const restored = isPriceRestored(property)
    if (!review) {
        const { price } = property
        return {
            decision: "failed",
            reasons: [textOk ? "review_failed" : "text_failed"],
            // A failed review must not forget that the lister put their price back
            price: restored ? { original: price, verdict: "unsure", applied: price, restored } : null,
            confidence: null,
            ...record,
        }
    }

    const reasons = []
    if (!textOk) reasons.push("text_failed")

    const { verdict } = review.price
    let { applied, unsure } = resolvePrice({ ...property, verdict })
    if (restored && applied !== property.price) {
        applied = property.price
        unsure = true
    }
    if (unsure) {
        reasons.push("price_unsure")
    } else if (!isSanePrice(applied, property)) {
        reasons.push("price_out_of_range")
        applied = property.price
    }

    // Signing up an agency is open to anyone: until an admin approves it, the admin approves its listings too.
    if (property.agencyId && property.agency?.status !== "APPROVED") reasons.push("agency_not_approved")
    if (!review.relevance.isRealListing) reasons.push("not_real_listing")
    if (review.relevance.spam) reasons.push("spam")
    for (const issue of new Set(review.photos.issues)) reasons.push(`photo_${issue}`)
    // Photos past the review's limit were never looked at.
    if ((Array.isArray(property.photos) ? property.photos.length : 0) > REVIEW_MAX_PHOTOS) {
        reasons.push("photos_not_all_reviewed")
    }
    // SECURITY: a picture that is not one of our own uploads may differ from what the review saw, or change after it.
    // An admin decides then (see areImagesVerified in the worker).
    if (!imagesVerified) reasons.push("images_not_verified")
    for (const [flag, reason] of Object.entries(CONSISTENCY_REASONS)) {
        if (review.consistency[flag] !== true) reasons.push(reason)
    }
    if (!(review.confidence >= AUTO_APPROVE_CONFIDENCE)) reasons.push("low_confidence")
    // Added only when everything else passed, so the admin sees what the switch alone held back.
    if (!reasons.length && !autoApproveEnabled) reasons.push("auto_approve_disabled")

    return {
        decision: reasons.length ? "needs_review" : "approved",
        reasons,
        price: { original: property.price, verdict, applied, ...(restored ? { restored } : {}) },
        confidence: review.confidence,
        ...record,
    }
}
