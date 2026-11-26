// Publishing runs the web's whole approval (transaction, notifications, revalidation), so it gets longer than a
// cache revalidation.
const REQUEST_TIMEOUT_MS = 30_000
const RETRY_DELAY_MS = 1000
const APPROVE_PATH = "/api/internal/property-auto-approve"
const RESULTS = ["approved", "skipped"]

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Asks the imotko web app to publish a listing the review approved. The web refuses ("skipped") when the content
 * changed meanwhile. Never rejects: one retry on a 5xx or a network failure, then "failed" and the sweep tries
 * again. Logs the property id, status code, error name and cause code only.
 *
 * @param {{ webUrl: string, internalSecret: string, fetchImpl?: typeof fetch, sleep?: (ms: number) => Promise<void>,
 *   logger?: { error: (event: string, fields: object) => void } }} options
 * @returns {({ propertyId, contentUpdatedAt }: { propertyId: string, contentUpdatedAt: number }) =>
 *   Promise<"approved" | "skipped" | "failed">}
 */
export function createWebApprover({ webUrl, internalSecret, fetchImpl = fetch, sleep = wait, logger }) {
    const log = fields => {
        try {
            logger?.error("property_auto_approve_failed", fields)
        } catch {
            // Logging must never turn a finished write into a failure.
        }
    }

    // A result string ends the attempts; null asks for the retry
    const attempt = async (body, propertyId, number) => {
        try {
            const response = await fetchImpl(`${webUrl}${APPROVE_PATH}`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Imotko-Internal-Secret": internalSecret },
                body,
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
            if (response.ok) {
                const { status } = await response.json()
                if (RESULTS.includes(status)) return status
                log({ propertyId, attempt: number, status: response.status })
                return "failed"
            }
            log({ propertyId, attempt: number, status: response.status })
            return response.status < 500 ? "failed" : null
        } catch (error) {
            const causeCode = error?.cause?.code
            log({ propertyId, attempt: number, errorCode: error?.name || "unknown", ...(causeCode ? { causeCode } : {}) })
            return null
        }
    }

    return async ({ propertyId, contentUpdatedAt }) => {
        const body = JSON.stringify({ propertyId, contentUpdatedAt })
        const first = await attempt(body, propertyId, 1)
        if (first) return first
        await sleep(RETRY_DELAY_MS)
        return (await attempt(body, propertyId, 2)) ?? "failed"
    }
}
