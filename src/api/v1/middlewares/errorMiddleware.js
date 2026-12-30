import { logEvents } from "./logger.js"
import morgan from "morgan"
import chalk from "chalk"
import createError from "http-errors"

// Define a custom Morgan format for errors
morgan.token("errorMessage", (req, res) => res.locals.errorMessage || "No Error Message")

const GENERIC_MESSAGE = "Something went wrong"

/**
 * The message a client may see.
 *
 * SECURITY: unexpected crashes (Prisma, network and JavaScript errors) carry internals such as table names, queries,
 * hosts and file paths, and they were sent to the client as they were. The full text still goes to the logs. Messages
 * our own code writes (createError(...) or a plain new Error("Failed to load ...")) are unchanged, because the app
 * shows some of them.
 * @param {Error & { status?: number, code?: string }} error - Error object
 * @param {number} status - Response status
 * @returns {string} Message for the response body
 */
const toClientMessage = (error, status) => {
    if (!error.message) return GENERIC_MESSAGE
    if (status < 500 || process.env.NODE_ENV === "development") return error.message
    const isOwnError = createError.isHttpError(error) || (error.constructor === Error && !error.code)
    return isOwnError ? error.message : GENERIC_MESSAGE
}

/**
 * Error handling middleware
 * @param {Error & { status?: number, errors?: any }} error - Error object
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {import('express').NextFunction} next - Express next function
 * @returns {Promise<void>}
 */
export const errorMiddleware = async (error, req, res, next) => {
    // `express.json()` reports these when the client disconnects before its
    // request body has arrived. There is no response channel left to use and
    // recording them as 500s turns a client-side cancellation loop into noisy
    // server errors. `req.destroyed` is not a disconnect signal: Node destroys
    // the request stream once its body has been read, so checking it here
    // silently dropped every error on requests with a JSON body.
    if (res.destroyed || error?.type === "request.aborted") return

    const status = error.status || 500 // Default to 500 if no status provided
    const message = error.message || GENERIC_MESSAGE // Full text, for the logs only
    const errors = error.errors || null // Details for validation or specific errors
    const stack = process.env.NODE_ENV === "development" ? error.stack : undefined // Stack trace in development

    // Log to file
    await logEvents(`${error.name}: ${error.message}`, "errLog.txt")

    // Store the error message for use in Morgan logging
    res.locals.errorMessage = message

    // Log the error to the console in red color using Chalk
    console.error(
        chalk.red.bold(`Error Status: ${status}`),
        chalk.red(`Message: ${message}`),
        chalk.red(stack ? `Stack: ${stack}` : "")
    )

    // Use Morgan to log the request and error details
    morgan((tokens, req, res) => {
        return [
            chalk.red("ERROR >>>"),
            chalk.yellow(tokens.method(req, res)),
            chalk.cyan(tokens.url(req, res)),
            chalk.red(`Status: ${tokens.status(req, res)}`),
            chalk.red(`Message: ${res.locals.errorMessage}`),
            chalk.magenta(`Response Time: ${tokens["response-time"](req, res)} ms`),
        ].join(" ")
    })(req, res, () => {})

    // RELIABILITY(API-04): an error that comes after the answer has started cannot be answered again. Trying threw "headers
    // already sent" inside this async function, where Express does not catch it, and app.js then shut the whole API down.
    // A finished answer is left alone. An unfinished one goes to Express, which closes the connection so nobody waits for the rest.
    if (res.headersSent) return res.writableEnded ? undefined : next(error)

    // Return the standardized error response
    res.status(status).json({
        status,
        message: toClientMessage(error, status),
        ...(errors && { errors }), // Include detailed errors if available
        ...(stack && { stack }), // Include stack trace in development
    })
}
