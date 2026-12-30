import { AgencyApprovalStatus, MessageStatus, PropertyStatus } from "#generated/prisma/enums.ts"
import { NOT_IMOTKO_SELLER } from "#config/imotkoSeller.config.js"
import { stripContactDetails } from "#shared/property_rules/contact_details.js"
import { findLocationValues, toLocationLabel, toStoredLocationNames } from "./locations.js"

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_LIMIT = 20
const MAX_PHOTOS = 8

// id breaks ties, so a row never moves between pages.
const NEWEST_FIRST = [{ createdAt: "desc" }, { id: "desc" }]

/**
 * SECURITY: everything selected here is sent to Claude. The owner, renter, creator, internal remarks, property deed and
 * edit history stay out. Add a field only after checking that it holds no personal data.
 */
const PROPERTY_ROW_SELECT = {
    id: true,
    name: true,
    slug: true,
    status: true,
    type: true,
    listingType: true,
    price: true,
    priceUnit: true,
    size: true,
    district: true,
    country: true,
    featured: true,
    createdAt: true,
    firstPublishedAt: true,
    externalId: true,
    agencyId: true,
    agency: { select: { id: true, name: true } },
    propertyLocation: { select: { name: true } },
}

const PROPERTY_DETAIL_SELECT = {
    ...PROPERTY_ROW_SELECT,
    description: true,
    photos: true,
    address: true,
    attributes: true,
    yearBuilt: true,
    inDevelopment: true,
    featuredUntil: true,
    bumpedAt: true,
    updatedAt: true,
    _count: { select: { views: true, PropertyFavorite: true } },
}

const AGENCY_ROW_SELECT = {
    id: true,
    name: true,
    slug: true,
    location: true,
    status: true,
    plan: true,
    planUntil: true,
    credits: true,
    createdAt: true,
    _count: { select: { properties: { where: { status: PropertyStatus.PUBLISHED } } } },
}

/**
 * SECURITY: no name, email or phone. fullDesc and source are left out too: both are free text and can
 * contain a phone number or a name.
 * teaserDesc is what agencies already see before they unlock a lead.
 */
const LEAD_ROW_SELECT = {
    id: true,
    intent: true,
    teaserDesc: true,
    location: true,
    propertyType: true,
    priceFrom: true,
    priceTo: true,
    sizeFrom: true,
    sizeTo: true,
    size: true,
    isActive: true,
    sharedWithAgencies: true,
    paidUnlockCount: true,
    createdAt: true,
}

const withoutUndefined = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined))

const range = bounds => {
    const filter = withoutUndefined(bounds)
    return Object.keys(filter).length ? filter : undefined
}

const unknownLocation = ({ location, page = 1, limit = DEFAULT_LIMIT }) => ({
    total: 0,
    page,
    limit,
    rows: [],
    note: `No location matches "${location}". Use the full name of a city or municipality, for example "Скопје" or "Гази Баба".`,
})

const containsText = text => (text ? { contains: text, mode: "insensitive" } : undefined)

/** Names and descriptions are stored per language: Macedonian first, then English, then any language that has text. */
const toText = value => {
    if (typeof value === "string") return value
    return value?.mk || value?.en || Object.values(value ?? {}).find(text => typeof text === "string" && text) || null
}

/**
 * FIX(MCP-02): a private seller's text is saved as typed, and the AI worker removes phone numbers and emails only later.
 * Pending listings therefore returned the seller's contact details, so they are removed here as well.
 */
const cleanPrivateText = (text, options) => (text === null ? null : stripContactDetails(text, options))

/**
 * SECURITY: only the public "large" size. The stored image also names the clean original, which has no watermark.
 */
const toPhotoUrls = photos =>
    (Array.isArray(photos) ? photos : [])
        .map(photo => photo?.sizes?.large)
        .filter(Boolean)
        .slice(0, MAX_PHOTOS)

const toPropertyRow = ({ name, slug, externalId, agencyId, propertyLocation, ...row }) => {
    const title = toText(name)
    return {
        ...row,
        name: agencyId ? title : cleanPrivateText(title),
        // The slug is made from the title, so it can hold the same phone number until the listing is approved.
        slug: agencyId || row.status === PropertyStatus.PUBLISHED ? slug : null,
        // The agency's own code for the listing. A private seller has none, so anything stored there stays out.
        ...(agencyId ? { code: externalId?.trim() || null } : {}),
        location: toLocationLabel(propertyLocation?.name),
        sellerType: agencyId ? "agency" : "private",
    }
}

const toPropertyDetail = ({ description, photos, address, _count, ...row }) => {
    const text = toText(description)
    return {
        ...toPropertyRow(row),
        description: row.agencyId ? text : cleanPrivateText(text, { format: "html" }),
        // A private seller's street address is usually their home.
        // Photos of a private home stay out for the same reason.
        ...(row.agencyId ? { address, photos: toPhotoUrls(photos) } : {}),
        views: _count.views,
        favorites: _count.PropertyFavorite,
    }
}

const toLeadRow = row => ({ ...row, location: toLocationLabel(row.location) })

const toAgencyRow = ({ _count, ...row }) => ({ ...row, publishedListings: _count.properties })

/**
 * Queries behind the MCP tools. They skip the public API's services on purpose: those can record a view, and they hide
 * unpublished listings and hidden agencies, which an admin needs to see.
 *
 * @param {object} options
 * @param {object} options.db - Client from createReadOnlyDb, never the plain Prisma client
 * @param {() => Date} [options.now] - Clock
 * @returns {object} Read functions
 */
export const createMcpReads = ({ db, now = () => new Date() }) => {
    const paged = async ({ model, where, select, toRow = row => row, page = 1, limit = DEFAULT_LIMIT }) => {
        const [total, rows] = await Promise.all([
            model.count({ where }),
            model.findMany({ where, select, orderBy: NEWEST_FIRST, skip: (page - 1) * limit, take: limit }),
        ])
        return { total, page, limit, rows: rows.map(toRow) }
    }

    const searchProperties = async ({
        location,
        listingType,
        type,
        status = PropertyStatus.PUBLISHED,
        agencyId,
        priceFrom,
        priceTo,
        sizeFrom,
        sizeTo,
        page = 1,
        limit = DEFAULT_LIMIT,
    } = {}) => {
        const locationValues = location ? findLocationValues(location) : undefined
        if (locationValues && !locationValues.length) return unknownLocation({ location, page, limit })

        const locationNames = locationValues && toStoredLocationNames(locationValues)
        const hasPriceFilter = priceFrom !== undefined || priceTo !== undefined

        return paged({
            model: db.property,
            where: withoutUndefined({
                status,
                listingType,
                type,
                agencyId,
                // The parent check also finds municipalities that the dictionary no longer lists.
                propertyLocation: locationNames && {
                    OR: [{ name: { in: locationNames } }, { parent: { name: { in: locationNames } } }],
                },
                // Price 0 means "on request", so without gt: 0 those listings would count as the cheapest ones.
                price: range({ gt: hasPriceFilter ? 0 : undefined, gte: priceFrom, lte: priceTo }),
                size: range({ gte: sizeFrom, lte: sizeTo }),
            }),
            select: PROPERTY_ROW_SELECT,
            toRow: toPropertyRow,
            page,
            limit,
        })
    }

    const getProperty = async ({ id }) => {
        const property = await db.property.findUnique({ where: { id }, select: PROPERTY_DETAIL_SELECT })
        return property ? toPropertyDetail(property) : null
    }

    const searchAgencies = ({ query, status = AgencyApprovalStatus.APPROVED, plan, page, limit } = {}) =>
        paged({
            model: db.agency,
            where: withoutUndefined({ id: NOT_IMOTKO_SELLER, status, plan, name: containsText(query) }),
            select: AGENCY_ROW_SELECT,
            toRow: toAgencyRow,
            page,
            limit,
        })

    const listLeads = async ({ intent, location, isActive, createdFrom, createdTo, page, limit } = {}) => {
        const locationValues = location ? findLocationValues(location) : undefined
        if (locationValues && !locationValues.length) return unknownLocation({ location, page, limit })

        return paged({
            model: db.lead,
            where: withoutUndefined({
                intent,
                location: locationValues && { in: locationValues },
                isActive,
                createdAt: range({ gte: createdFrom, lt: createdTo }),
            }),
            select: LEAD_ROW_SELECT,
            toRow: toLeadRow,
            page,
            limit,
        })
    }

    const getAdminStats = async () => {
        const end = now()
        const weekAgo = new Date(end.getTime() - WEEK_MS)
        const twoWeeksAgo = new Date(end.getTime() - 2 * WEEK_MS)

        const countWeeks = async (model, field) => {
            const [current, previous] = await Promise.all([
                model.count({ where: { [field]: { gte: weekAgo, lt: end } } }),
                model.count({ where: { [field]: { gte: twoWeeksAgo, lt: weekAgo } } }),
            ])
            return { current, previous }
        }

        const [
            pendingProperties,
            pendingAgencies,
            heldMessages,
            unapprovedAgencyReviews,
            openPropertyReports,
            leads,
            leadReveals,
            newUsers,
            newListings,
            publishedProperties,
            promotedProperties,
            activeLeads,
            agencyPlans,
        ] = await Promise.all([
            db.property.count({ where: { status: PropertyStatus.PENDING } }),
            // SELLER(IMO-2): the Imotko seller row is not a customer, so it is left out of the agency numbers.
            db.agency.count({ where: { status: AgencyApprovalStatus.PENDING, id: NOT_IMOTKO_SELLER } }),
            db.message.count({ where: { status: MessageStatus.PENDING_REVIEW } }),
            db.agencyReview.count({ where: { approved: false } }),
            db.propertyReport.count({ where: { resolvedAt: null } }),
            countWeeks(db.lead, "createdAt"),
            countWeeks(db.leadReveal, "createdAt"),
            countWeeks(db.user, "createdAt"),
            // Set once, on the first approval, so edits and re-approvals are not counted as new listings.
            countWeeks(db.property, "firstPublishedAt"),
            db.property.count({ where: { status: PropertyStatus.PUBLISHED } }),
            db.property.count({ where: { featured: true } }),
            db.lead.count({ where: { isActive: true } }),
            db.agency.groupBy({
                by: ["plan"],
                where: { status: AgencyApprovalStatus.APPROVED, id: NOT_IMOTKO_SELLER },
                _count: { _all: true },
            }),
        ])

        return {
            queues: {
                pendingProperties,
                pendingAgencies,
                heldMessages,
                unapprovedAgencyReviews,
                openPropertyReports,
            },
            last7Days: { leads, leadReveals, newUsers, newListings },
            totals: {
                publishedProperties,
                promotedProperties,
                activeLeads,
                approvedAgenciesByPlan: Object.fromEntries(agencyPlans.map(({ plan, _count }) => [plan, _count._all])),
            },
        }
    }

    return { searchProperties, getProperty, searchAgencies, listLeads, getAdminStats }
}
