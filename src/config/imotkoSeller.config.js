/**
 * Imotko as the seller of the listings its admins post for owners who have no account.
 * It is a row in "Agency", so listings, chat and the app work as for an agency, but it is not a customer:
 * agency lists and counts leave it out. Do not add it to HIDDEN_AGENCY_IDS, that would hide its listings.
 * The id is fixed by the migration 20261230120000_imotko_seller_listings and is the same in the website.
 */
export const IMOTKO_SELLER_AGENCY_ID = "imotko-seller"

/**
 * @param {string|null|undefined} agencyId
 * @returns {boolean}
 */
export const isImotkoSellerId = agencyId => agencyId === IMOTKO_SELLER_AGENCY_ID

// For a Prisma filter over agencies: `where: { id: NOT_IMOTKO_SELLER }`
export const NOT_IMOTKO_SELLER = Object.freeze({ not: IMOTKO_SELLER_AGENCY_ID })
