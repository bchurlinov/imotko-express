import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import prisma from "#database/client.js"
import { getPropertiesService, getPropertyService } from "./properties.service.js"
import { FEATURED_ROTATION_MS, featuredIdsForPage } from "./utils/featuredPagination.js"
import { resolveCityLocationIds } from "./utils/queryHelpers.js"

const originalPropertyCount = prisma.property.count
const originalPropertyFindMany = prisma.property.findMany
const originalLocationFindFirst = prisma.propertyLocation.findFirst
const originalLocationFindMany = prisma.propertyLocation.findMany
const originalPropertyFindUnique = prisma.property.findUnique
const originalPropertyViewCreate = prisma.propertyView.create

afterEach(() => {
    prisma.property.count = originalPropertyCount
    prisma.property.findMany = originalPropertyFindMany
    prisma.propertyLocation.findFirst = originalLocationFindFirst
    prisma.propertyLocation.findMany = originalLocationFindMany
    prisma.property.findUnique = originalPropertyFindUnique
    prisma.propertyView.create = originalPropertyViewCreate
})

test("puts active promoted properties first and reserves twelve regular slots", async () => {
    const countQueries = []
    const findManyQueries = []

    prisma.property.count = async query => {
        countQueries.push(query)
        return 20
    }

    prisma.property.findMany = async query => {
        findManyQueries.push(query)

        if (query.select?.id) {
            return [{ id: "promoted-a" }, { id: "promoted-b" }, { id: "promoted-c" }, { id: "promoted-d" }]
        }

        if (query.where?.id?.in) {
            return [...query.where.id.in].reverse().map(id => ({ id, featured: true }))
        }

        return [
            { id: "expired", featured: true, featuredUntil: new Date(Date.now() - 1000) },
            { id: "regular", featured: false, featuredUntil: null },
        ]
    }

    const result = await getPropertiesService({ price_from: "100000", page: "1" })

    assert.equal(result.data.length, 5)
    assert.ok(result.data.slice(0, 3).every(property => property.id.startsWith("promoted-")))
    assert.deepEqual(result.data.slice(3), [
        { id: "expired", featured: false },
        { id: "regular", featured: false },
    ])
    assert.equal(countQueries.length, 1)
    assert.deepEqual(result.pagination, {
        currentPage: 1,
        pageSize: 15,
        totalPages: 2,
        total: 20,
        hasMore: true,
    })

    const promotedIdQuery = findManyQueries.find(query => query.select?.id)
    assert.equal(promotedIdQuery.where.price, undefined)
    assert.equal(promotedIdQuery.where.OR, undefined)
    assert.deepEqual(promotedIdQuery.orderBy, { id: "asc" })
    assert.ok(promotedIdQuery.where.AND.some(condition => condition.featured === true))

    const normalQuery = findManyQueries.find(query => query.take === 12)
    assert.equal(normalQuery.skip, 0)
    assert.equal(JSON.stringify(normalQuery.where).includes('"featured"'), false)
    assert.equal(normalQuery.omit.featuredUntil, false)
})

test("keeps promoted properties in their natural spot, except on the page where they take a promoted slot", async () => {
    const promotedIds = ["promoted-a", "promoted-b", "promoted-c", "promoted-d", "promoted-e"]
    const activeUntil = new Date(Date.now() + 60 * 60 * 1000)

    prisma.property.count = async () => 6
    prisma.property.findMany = async query => {
        if (query.select?.id) return promotedIds.map(id => ({ id }))
        if (query.where?.id?.in) return query.where.id.in.map(id => ({ id, featured: true }))

        return [
            ...promotedIds.map(id => ({ id, featured: true, featuredUntil: activeUntil })),
            { id: "regular", featured: false, featuredUntil: null },
        ]
    }

    const result = await getPropertiesService({ page: "1" })
    const ids = result.data.map(property => property.id)
    const slotIds = ids.slice(0, 3)

    assert.equal(new Set(ids).size, ids.length)
    assert.deepEqual(ids.slice(3), [...promotedIds.filter(id => !slotIds.includes(id)), "regular"])
    // Still an active promotion in its natural spot, so it keeps the badge.
    assert.ok(result.data.slice(3, -1).every(property => property.featured === true))
    assert.ok(result.data.every(property => !("featuredUntil" in property)))
})

test("falls back to page one when the requested promoted search page is out of range", async () => {
    let countCall = 0
    let normalQuery

    prisma.property.count = async () => {
        countCall += 1
        return 13
    }

    prisma.property.findMany = async query => {
        if (query.select?.id) return [{ id: "promoted-a" }, { id: "promoted-b" }, { id: "promoted-c" }]
        if (query.where?.id?.in) return query.where.id.in.map(id => ({ id, featured: true }))

        normalQuery = query
        return []
    }

    const result = await getPropertiesService({ page: "999" })

    assert.equal(result.pagination.currentPage, 1)
    assert.equal(result.pagination.totalPages, 2)
    assert.equal(normalQuery.skip, 0)
})

test("widens a municipality to its whole city for promoted results", async () => {
    prisma.propertyLocation.findFirst = async () => ({ id: "karpos", parentId: "skopje" })
    prisma.propertyLocation.findMany = async () => [{ id: "karpos" }, { id: "centar" }, { id: "aerodrom" }]

    const ids = await resolveCityLocationIds("skopje-karpos")

    assert.deepEqual(ids, ["skopje", "karpos", "centar", "aerodrom"])
})

test("keeps promoted shuffling stable within the hour and advances it across pages", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"]
    const nowMs = FEATURED_ROTATION_MS * 100

    const firstPage = featuredIdsForPage(ids, 1, nowMs)
    const repeatedFirstPage = featuredIdsForPage(ids, 1, nowMs + FEATURED_ROTATION_MS - 1)
    const secondPage = featuredIdsForPage(ids, 2, nowMs)

    assert.deepEqual(repeatedFirstPage, firstPage)
    assert.equal(firstPage.length, 3)
    assert.equal(secondPage.length, 3)
    assert.equal(
        firstPage.some(id => secondPage.includes(id)),
        false
    )
})

const hasExclusion = where => (where.AND || []).some(condition => condition.listingType?.not === "short_term_rent")

test("legacy search and promoted queries leave out short-term rent", async () => {
    const countQueries = []
    const findManyQueries = []
    prisma.property.count = async query => {
        countQueries.push(query)
        return 0
    }
    prisma.property.findMany = async query => {
        findManyQueries.push(query)
        return []
    }

    await getPropertiesService({ page: "1" })

    assert.ok(countQueries.every(query => hasExclusion(query.where)))
    const promotedIdQuery = findManyQueries.find(query => query.select?.id)
    assert.ok(hasExclusion(promotedIdQuery.where))
})

test("an explicit short-term search from a legacy caller cannot match anything", async () => {
    const countQueries = []
    prisma.property.count = async query => {
        countQueries.push(query)
        return 0
    }
    prisma.property.findMany = async () => []

    await getPropertiesService({ listingType: "short_term_rent", page: "1" })

    const where = countQueries[0].where
    assert.equal(where.listingType, "short_term_rent")
    assert.ok(where.AND.some(condition => condition.listingType?.not === "short_term_rent"))
})

test("callers with the capability are not filtered, and guests filters maxGuests", async () => {
    const countQueries = []
    prisma.property.count = async query => {
        countQueries.push(query)
        return 0
    }
    prisma.property.findMany = async () => []

    await getPropertiesService({ guests: "4", page: "1" }, { capabilities: { shortTermRent: true } })

    assert.ok(countQueries.every(query => !hasExclusion(query.where)))
    assert.deepEqual(countQueries[0].where.maxGuests, { gte: 4 })
})

test("an allowed-listing-types list restricts an unfiltered search to those types", async () => {
    const countQueries = []
    prisma.property.count = async query => {
        countQueries.push(query)
        return 0
    }
    prisma.property.findMany = async () => []

    await getPropertiesService({ page: "1" }, { listingTypes: ["for_sale", "for_rent"] })

    assert.deepEqual(countQueries[0].where.listingType, { in: ["for_sale", "for_rent"] })
})

test("a requested listing type outside the allowed list matches nothing", async () => {
    const countQueries = []
    prisma.property.count = async query => {
        countQueries.push(query)
        return 0
    }
    prisma.property.findMany = async () => []

    await getPropertiesService(
        { listingType: "short_term_rent", page: "1" },
        { listingTypes: ["for_sale"], capabilities: { shortTermRent: true } }
    )

    assert.deepEqual(countQueries[0].where.listingType, { in: [] })
})

test("a requested listing type inside the allowed list is kept as is", async () => {
    const countQueries = []
    prisma.property.count = async query => {
        countQueries.push(query)
        return 0
    }
    prisma.property.findMany = async () => []

    await getPropertiesService({ listingType: "for_rent", page: "1" }, { listingTypes: ["for_sale", "for_rent"] })

    assert.equal(countQueries[0].where.listingType, "for_rent")
})

test("junk guests values are ignored", async () => {
    const countQueries = []
    prisma.property.count = async query => {
        countQueries.push(query)
        return 0
    }
    prisma.property.findMany = async () => []

    await getPropertiesService({ guests: "abc", page: "1" })
    await getPropertiesService({ guests: "0", page: "1" })

    assert.ok(countQueries.every(query => query.where.maxGuests === undefined))
})

test("a short-term listing opened by id looks missing to a legacy caller", async () => {
    let viewRecorded = false
    prisma.property.findUnique = async () => ({ id: "p1", agencyId: "a1", listingType: "short_term_rent" })
    prisma.propertyView.create = async () => {
        viewRecorded = true
    }

    const legacy = await getPropertyService("p1", {})
    assert.equal(legacy.data, null)
    assert.equal(viewRecorded, false)

    const templates = await getPropertyService("p1", {}, { capabilities: { shortTermRent: true } })
    assert.equal(templates.data.id, "p1")
})

// Public route limits (publicReadLimits). The fake database holds 4,985 listings and records every row query.
const fakeCatalogue = (total = 4985) => {
    const rowQueries = []
    const row = id => ({ id, description: { mk: "Опис" }, photos: [{ id: 1 }, { id: 2 }], price: 1, featured: false })
    prisma.property.count = async () => total
    prisma.property.findMany = async query => {
        if (query.select?.id) return [{ id: "promoted-a" }, { id: "promoted-b" }, { id: "promoted-c" }]
        rowQueries.push(query)
        if (query.where?.id?.in) return query.where.id.in.map(row)
        return Array.from({ length: query.take }, (_, index) => row(`p${query.skip + index}`))
    }
    return rowQueries
}
const publicRead = params => getPropertiesService(params, { publicReadLimits: true })
const bounds = { north: "42.1", south: "41.9", east: "21.6", west: "21.3" }
const assertSlim = rows => {
    assert.ok(rows.length > 0)
    for (const row of rows) {
        assert.equal("description" in row, false)
        assert.equal(row.photos.length, 1)
        assert.equal(row.price, 1)
    }
}

test("public lists end after the first 1,000 results and still show the real total", async () => {
    fakeCatalogue()

    const { pagination, data } = await publicRead({ limit: "15", page: "67" })

    assert.equal(data.length, 15)
    assert.deepEqual(pagination, { currentPage: 67, pageSize: 15, totalPages: 67, total: 4985, hasMore: false })
})

test("public list pages past the end are empty instead of page one again", async () => {
    for (const page of ["68", "99999"]) {
        const rowQueries = fakeCatalogue()

        const { data, pagination } = await publicRead({ limit: "15", page })

        assert.deepEqual(data, [])
        assert.equal(pagination.hasMore, false)
        assert.equal(pagination.currentPage, Number(page))
        assert.equal(pagination.total, 4985)
        assert.equal(rowQueries.length, 0)
    }
})

test("public list pages inside the limit keep full rows", async () => {
    fakeCatalogue()

    const { data, pagination } = await publicRead({ limit: "15", page: "2" })

    assert.equal(pagination.hasMore, true)
    assert.ok(data.every(row => row.description && row.photos.length === 2))
})

test("a short public search keeps its own number of pages", async () => {
    fakeCatalogue(20)

    assert.equal((await publicRead({ limit: "15", page: "1" })).pagination.totalPages, 2)
})

test("the app's first map request, without bounds, gets 300 slim rows", async () => {
    const rowQueries = fakeCatalogue()

    const { data } = await publicRead({ limit: "300" })

    assert.equal(data.length, 300)
    assertSlim(data)
    assert.ok(rowQueries.every(query => query.omit.description === true))
})

test("public map requests get at most 300 rows and only page one", async () => {
    const rowQueries = fakeCatalogue()

    const { data, pagination } = await publicRead({ ...bounds, limit: "500", page: "3" })

    assert.equal(data.length, 300)
    assertSlim(data)
    assert.equal(pagination.currentPage, 1)
    assert.equal(pagination.hasMore, false)
    assert.ok(rowQueries.every(query => !query.skip))
})

test("public map requests for promoted listings or picked ids are slim too", async () => {
    fakeCatalogue()

    assertSlim((await publicRead({ ...bounds, limit: "100", featured: "true" })).data)
    assertSlim((await publicRead({ ...bounds, limit: "100", ids: "a,b" })).data)
})

test("without the public limits a caller still gets 500 full rows", async () => {
    fakeCatalogue()

    const { data } = await getPropertiesService({ ...bounds, limit: "500" })

    assert.equal(data.length, 500)
    assert.ok(data.every(row => row.description && row.photos.length === 2))
})
