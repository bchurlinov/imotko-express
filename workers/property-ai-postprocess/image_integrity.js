// The hosts our own uploads are served from: both Supabase projects (same list as the web's storage_image_url.js) and
// the older S3 buckets that some existing listings still use.
const SUPABASE_HOSTS = ["fztyilnlnircvjhsfoyu.supabase.co", "oemjvahdgigmzhfklwxu.supabase.co"]
const LEGACY_HOSTS = [
    "imotko-bucket.s3.amazonaws.com",
    "imotko-source-bucket.s3.eu-north-1.amazonaws.com",
    "imotko-destination-bucket.s3.eu-north-1.amazonaws.com",
    "imotko-destination-bucket-dev.s3.us-east-1.amazonaws.com",
]
// Any folder of the bucket: listings from before the uploads/ layout keep their photos elsewhere in it.
const SUPABASE_FOLDER = /^\/storage\/v1\/object\/public\/imotko-prod\/(.+)\/[^/]+$/
const SIZE_KEYS = ["small", "medium", "large"]

// Returns the upload folder of one of our own image URLs, or null when the URL is not ours.
const uploadFolderOf = value => {
    try {
        const url = new URL(value)
        if (url.protocol !== "https:" || url.port || url.username || url.password) return null
        if (LEGACY_HOSTS.includes(url.hostname)) return url.hostname
        if (!SUPABASE_HOSTS.includes(url.hostname) || /%/.test(url.pathname)) return null
        return url.pathname.match(SUPABASE_FOLDER)?.[1] ?? null
    } catch {
        return null
    }
}

const isOwnImage = image => {
    const sizes = image?.sizes
    if (!sizes || typeof sizes !== "object") return false
    const urls = SIZE_KEYS.map(size => sizes[size]).filter(url => url !== undefined && url !== null && url !== "")
    const folders = new Set(urls.map(uploadFolderOf))
    return urls.length > 0 && folders.size === 1 && !folders.has(null)
}

const toImages = value => (Array.isArray(value) ? value : value && Object.keys(value).length ? [value] : [])

/**
 * Whether every photo and floor plan is a file we stored, with all of its sizes made from the same upload.
 *
 * SECURITY: the image list comes from the lister's request, and the AI review opens only one size of each photo. A
 * crafted request could give a clean "medium" and a different "small" or "large", point a size at another website where
 * the picture can be swapped later, or leave the URLs out so the photo was skipped. Such a listing could be published
 * with pictures nobody looked at. Our uploader writes all sizes of a photo into one folder, so normal listings pass.
 * @param {{ photos?: unknown, propertyPlan?: unknown }} property - Stored listing
 * @returns {boolean} False sends the listing to an admin instead of publishing it automatically
 */
export const areImagesVerified = property =>
    [...toImages(property?.photos), ...toImages(property?.propertyPlan)].every(isOwnImage)
