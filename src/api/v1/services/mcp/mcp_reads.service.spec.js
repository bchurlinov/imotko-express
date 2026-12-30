import assert from "node:assert/strict"
import test from "node:test"
import { createMcpReads } from "./mcp_reads.service.js"
import { createReadOnlyDb } from "./read_only_db.js"

const NOW = new Date("2026-12-22T12:00:00Z")

const EMPTY_RESULTS = { findMany: [], findUnique: null, count: 0, groupBy: [] }
const MODELS = [
    "property",
    "propertyLocation",
    "propertyReport",
    "agency",
    "agencyReview",
    "lead",
    "leadReveal",
    "user",
    "message",
]

/**
 * Fake Prisma client that records every call. `results` maps "model.method" to a value. It is used through createReadOnlyDb, so any write throws.
 */
const setup = (results = {}) => {
    const calls = []
    const answer = (model, method, args) => {
        calls.push({ model, method, args })
        const result = results[`${model}.${method}`]
        return result === undefined ? EMPTY_RESULTS[method] : result
    }
    const db = Object.fromEntries(
        MODELS.map(model => [
            model,
            Object.fromEntries(
                Object.keys(EMPTY_RESULTS).map(method => [method, async args => answer(model, method, args)])
            ),
        ])
    )
    const callsTo = (model, method) => calls.filter(call => call.model === model && call.method === method)
    return {
        reads: createMcpReads({ db: createReadOnlyDb(db), now: () => NOW }),
        calls,
        argsOf: (model, method) => callsTo(model, method)[0].args,
        callsTo,
    }
}

// The exact column lists: a new column, personal or not, must be added here on purpose.
const PROPERTY_ROW_COLUMNS = [
    "agency",
    "agencyId",
    "country",
    "createdAt",
    "district",
    "externalId",
    "featured",
    "firstPublishedAt",
    "id",
    "listingType",
    "name",
    "price",
    "priceUnit",
    "propertyLocation",
    "size",
    "slug",
    "status",
    "type",
]

test("listLeads selects only columns without personal data", async () => {
    const { reads, argsOf } = setup()
    await reads.listLeads()
    assert.deepEqual(Object.keys(argsOf("lead", "findMany").select).sort(), [
        "createdAt",
        "id",
        "intent",
        "isActive",
        "location",
        "paidUnlockCount",
        "priceFrom",
        "priceTo",
        "propertyType",
        "sharedWithAgencies",
        "size",
        "sizeFrom",
        "sizeTo",
        "teaserDesc",
    ])
})

test("listLeads applies its filters", async () => {
    const { reads, argsOf } = setup()
    const createdFrom = new Date("2026-12-01T00:00:00Z")
    const createdTo = new Date("2026-12-10T00:00:00Z")
    await reads.listLeads({ intent: "BUYING", location: "Охрид", isActive: false, createdFrom, createdTo })
    const { where } = argsOf("lead", "findMany")
    assert.deepEqual(where, {
        intent: "BUYING",
        location: { in: ["ohrid"] },
        isActive: false,
        createdAt: { gte: createdFrom, lt: createdTo },
    })
    assert.deepEqual(argsOf("lead", "count").where, where)
})

test("leads in Скопје include leads for its municipalities, with readable locations", async () => {
    const { reads, argsOf } = setup({ "lead.findMany": [{ id: "l1", location: "skopje-gazi_baba" }] })
    const { rows } = await reads.listLeads({ location: "Скопје" })
    const values = argsOf("lead", "findMany").where.location.in
    assert.ok(values.includes("skopje") && values.includes("skopje-gazi_baba"))
    assert.deepEqual(rows, [{ id: "l1", location: "Скопје - Гази Баба" }])
})

test("property queries select only the listed columns", async () => {
    const { reads, argsOf } = setup()
    await reads.searchProperties()
    await reads.getProperty({ id: "p1" })
    const row = argsOf("property", "findMany").select
    const detail = argsOf("property", "findUnique").select
    assert.deepEqual(Object.keys(row).sort(), PROPERTY_ROW_COLUMNS)
    assert.deepEqual(
        Object.keys(detail).sort(),
        [
            ...PROPERTY_ROW_COLUMNS,
            "_count",
            "address",
            "attributes",
            "bumpedAt",
            "description",
            "featuredUntil",
            "inDevelopment",
            "photos",
            "updatedAt",
            "yearBuilt",
        ].sort()
    )
    for (const select of [row, detail]) {
        assert.deepEqual(select.agency, { select: { id: true, name: true } })
        assert.deepEqual(select.propertyLocation, { select: { name: true } })
    }
})

test("agency queries select only columns without contact details", async () => {
    const { reads, argsOf } = setup()
    await reads.searchAgencies()
    assert.deepEqual(Object.keys(argsOf("agency", "findMany").select).sort(), [
        "_count",
        "createdAt",
        "credits",
        "id",
        "location",
        "name",
        "plan",
        "planUntil",
        "slug",
        "status",
    ])
})

test("searchAgencies filters by name, status and plan, and flattens the listing count", async () => {
    const { reads, argsOf } = setup({
        "agency.findMany": [{ id: "a1", name: "Delta", _count: { properties: 7 } }],
        "agency.count": 1,
    })
    const result = await reads.searchAgencies({ query: "del", plan: "PREMIUM" })
    assert.deepEqual(argsOf("agency", "findMany").where, {
        id: { not: "imotko-seller" },
        status: "APPROVED",
        plan: "PREMIUM",
        name: { contains: "del", mode: "insensitive" },
    })
    assert.deepEqual(result, {
        total: 1,
        page: 1,
        limit: 20,
        rows: [{ id: "a1", name: "Delta", publishedListings: 7 }],
    })
})

test("searchProperties applies its filters and defaults to published listings", async () => {
    const { reads, argsOf } = setup()
    await reads.searchProperties({
        listingType: "for_rent",
        type: "flat",
        agencyId: "a1",
        priceFrom: 100,
        priceTo: 500,
        sizeFrom: 40,
    })
    const { where } = argsOf("property", "findMany")
    assert.deepEqual(where, {
        status: "PUBLISHED",
        listingType: "for_rent",
        type: "flat",
        agencyId: "a1",
        price: { gt: 0, gte: 100, lte: 500 },
        size: { gte: 40 },
    })
    assert.deepEqual(argsOf("property", "count").where, where)
})

test("an unknown location returns no rows and a note, not every row", async () => {
    for (const [read, model] of [
        ["searchProperties", "property"],
        ["listLeads", "lead"],
    ]) {
        const { reads, callsTo } = setup()
        const result = await reads[read]({ location: "Nowhere" })
        assert.deepEqual(result.rows, [])
        assert.equal(result.total, 0)
        assert.match(result.note, /No location matches "Nowhere"/)
        assert.equal(callsTo(model, "findMany").length, 0)
    }
})

test("listings in Скопје include the city, its municipalities and anything stored below it", async () => {
    const { reads, argsOf } = setup()
    await reads.searchProperties({ location: "Скопје" })
    const { OR } = argsOf("property", "findMany").where.propertyLocation
    const names = OR[0].name.in
    assert.ok(names.includes("skopje") && names.includes("gazi_baba"))
    assert.deepEqual(OR[1], { parent: { name: { in: names } } })
})

test("a price filter leaves out listings without a price, which are stored as 0", async () => {
    const { reads, argsOf } = setup()
    await reads.searchProperties({ priceTo: 50000 })
    assert.deepEqual(argsOf("property", "findMany").where.price, { gt: 0, lte: 50000 })
})

test("private listings lose contact details from their text, and their slug until published", async () => {
    const listing = {
        name: { mk: "Стан 070 123 456" },
        description: { mk: "<p>Јавете се на owner@example.com</p>" },
        slug: "stan-070-123-456",
        agency: null,
        agencyId: null,
        _count: { views: 0, PropertyFavorite: 0 },
    }
    const detailOf = async overrides =>
        setup({ "property.findUnique": { ...listing, ...overrides } }).reads.getProperty({ id: "p1" })

    const pending = await detailOf({ status: "PENDING" })
    assert.doesNotMatch(JSON.stringify(pending), /070|123|owner@/)
    assert.equal(pending.slug, null)
    assert.equal((await detailOf({ status: "PUBLISHED", slug: "stan" })).slug, "stan")

    const agencyListing = await detailOf({ status: "PENDING", agencyId: "a1" })
    assert.equal(agencyListing.name, "Стан 070 123 456")
    assert.equal(agencyListing.slug, "stan-070-123-456")
})

test("getProperty returns null for an unknown id", async () => {
    const { reads } = setup()
    assert.equal(await reads.getProperty({ id: "missing" }), null)
})

test("names fall back from Macedonian to English to any text", async () => {
    const names = [{ mk: "Стан", en: "Flat" }, { mk: "", en: "Flat" }, { sq: "Banesë" }, "Plain", null]
    const { reads } = setup({ "property.findMany": names.map(name => ({ name })) })
    const { rows } = await reads.searchProperties()
    assert.deepEqual(
        rows.map(row => row.name),
        ["Стан", "Flat", "Banesë", "Plain", null]
    )
})

test("getProperty flattens location, seller type and counts", async () => {
    const { reads } = setup({
        "property.findUnique": {
            id: "p1",
            name: { mk: "Стан" },
            description: { mk: "Опис" },
            slug: "stan",
            agencyId: "a1",
            agency: { id: "a1", name: "Delta" },
            address: "Street 1",
            externalId: " 15342 ",
            photos: [
                { id: "i1", name: "a.jpg", sizes: { small: "s1", medium: "m1", large: "l1" }, original: "secret" },
                { id: "i2", name: "b.jpg", sizes: {} },
                null,
                { id: "i3", name: "c.jpg", sizes: { large: "l3" } },
            ],
            propertyLocation: { name: "gazi_baba" },
            _count: { views: 12, PropertyFavorite: 3 },
        },
    })
    assert.deepEqual(await reads.getProperty({ id: "p1" }), {
        id: "p1",
        name: "Стан",
        description: "Опис",
        slug: "stan",
        agency: { id: "a1", name: "Delta" },
        address: "Street 1",
        code: "15342",
        photos: ["l1", "l3"],
        location: "Скопје - Гази Баба",
        sellerType: "agency",
        views: 12,
        favorites: 3,
    })
})

test("search rows carry the agency's code, null when empty, and none for private listings", async () => {
    const { reads } = setup({
        "property.findMany": [
            { agencyId: "a1", externalId: "L1100" },
            { agencyId: "a1", externalId: " " },
            { agencyId: "a1", externalId: null },
            { agencyId: null, externalId: "070123456" },
        ],
    })
    const { rows } = await reads.searchProperties()
    assert.deepEqual(
        rows.map(row => row.code),
        ["L1100", null, null, undefined]
    )
    assert.ok(rows.every(row => !("externalId" in row)))
})

test("an agency listing returns at most 8 photos, and an empty list when it has none", async () => {
    const photosOf = async photos =>
        (
            await setup({
                "property.findUnique": { agencyId: "a1", photos, _count: { views: 0, PropertyFavorite: 0 } },
            }).reads.getProperty({ id: "p1" })
        ).photos
    const many = Array.from({ length: 12 }, (_, i) => ({ sizes: { large: `l${i}` } }))
    assert.deepEqual(
        await photosOf(many),
        many.slice(0, 8).map(photo => photo.sizes.large)
    )
    assert.deepEqual(await photosOf(null), [])
})

test("a private listing never returns its street address, code or photos", async () => {
    const { reads } = setup({
        "property.findUnique": {
            id: "p1",
            name: "Flat",
            description: null,
            agencyId: null,
            agency: null,
            address: "Street 1",
            externalId: "070123456",
            photos: [{ sizes: { large: "l1" } }],
            propertyLocation: null,
            _count: { views: 0, PropertyFavorite: 0 },
        },
    })
    const property = await reads.getProperty({ id: "p1" })
    for (const field of ["address", "code", "externalId", "photos"]) assert.equal(field in property, false, field)
    assert.equal(property.sellerType, "private")
    assert.equal(property.location, null)
})

test("paging skips earlier pages in a stable order", async () => {
    const { reads, argsOf } = setup()
    await reads.searchProperties({ page: 3, limit: 10 })
    const { skip, take, orderBy } = argsOf("property", "findMany")
    assert.deepEqual({ skip, take, orderBy }, { skip: 20, take: 10, orderBy: [{ createdAt: "desc" }, { id: "desc" }] })
})

test("admin stats compare the last 7 days with the 7 before", async () => {
    const { reads, callsTo } = setup()
    await reads.getAdminStats()
    const current = { gte: new Date("2026-12-15T12:00:00Z"), lt: NOW }
    const previous = { gte: new Date("2026-12-08T12:00:00Z"), lt: new Date("2026-12-15T12:00:00Z") }
    for (const [model, field] of [
        ["lead", "createdAt"],
        ["leadReveal", "createdAt"],
        ["user", "createdAt"],
        ["property", "firstPublishedAt"],
    ]) {
        const windows = callsTo(model, "count")
            .map(call => call.args.where[field])
            .filter(Boolean)
        assert.deepEqual(windows, [current, previous], model)
    }
})

test("admin stats count each queue and total with the right filter", async () => {
    const { reads, callsTo } = setup({
        "propertyReport.count": 4,
        "agency.groupBy": [
            { plan: "FREE", _count: { _all: 9 } },
            { plan: "PREMIUM", _count: { _all: 2 } },
        ],
    })
    const stats = await reads.getAdminStats()
    const filters = model => callsTo(model, "count").map(call => call.args.where)
    assert.deepEqual(filters("message"), [{ status: "PENDING_REVIEW" }])
    // The Imotko seller is not an agency customer, so it is in no agency number.
    assert.deepEqual(filters("agency"), [{ status: "PENDING", id: { not: "imotko-seller" } }])
    assert.deepEqual(callsTo("agency", "groupBy")[0].args.where, { status: "APPROVED", id: { not: "imotko-seller" } })
    assert.deepEqual(filters("agencyReview"), [{ approved: false }])
    assert.deepEqual(filters("propertyReport"), [{ resolvedAt: null }])
    for (const where of [{ status: "PENDING" }, { status: "PUBLISHED" }, { featured: true }]) {
        assert.ok(filters("property").some(filter => JSON.stringify(filter) === JSON.stringify(where)))
    }
    assert.equal(stats.queues.openPropertyReports, 4)
    assert.deepEqual(stats.totals.approvedAgenciesByPlan, { FREE: 9, PREMIUM: 2 })
    assert.deepEqual(Object.keys(stats.last7Days), ["leads", "leadReveals", "newUsers", "newListings"])
})
