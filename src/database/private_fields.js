// Left out of every database read unless a query asks for the field by name (Prisma `omit`).
export const PRIVATE_FIELDS = {
    user: {
        accessToken: true,
        refreshToken: true,
        ipAddress: true,
        hashedPassword: true,
    },
    property: {
        // Auto-approval internals: never part of an API response. The worker selects them explicitly.
        contentUpdatedAt: true,
        aiReview: true,
        // SELLER(IMO-1): links an Imotko listing to the owner's contact record. Favourites return the whole property
        // row to the app, so hiding it per query would leak it.
        outreachOwnerId: true,
    },
}
