import createError from "http-errors"
import prisma from "#database/client.js"

const normalizeEmail = value => (typeof value === "string" ? value.trim().toLowerCase() : "")

/**
 * Whether a verified token belongs to a User row.
 * Same rule as resolveChatIdentity: the Supabase link decides. The email only counts while the row is not linked yet,
 * because /create-user (what the app calls after login) creates rows without a supabaseUserId.
 * @param {{ id?: string, email?: string } | undefined} tokenUser - req.user, set by verifySupabaseToken
 * @param {{ supabaseUserId: string | null, email: string | null } | null} user - User row named in the URL
 * @returns {boolean} True when the token owns the row
 */
export const isTokenOwner = (tokenUser, user) => {
    if (!tokenUser?.id || !user) return false
    if (user.supabaseUserId) return user.supabaseUserId === tokenUser.id
    const email = normalizeEmail(tokenUser.email)
    return email !== "" && email === normalizeEmail(user.email)
}

/**
 * SECURITY: only lets a caller act on their own /users/:id/... data. Use it after verifySupabaseToken.
 *
 * Why: verifySupabaseToken proves that the caller is signed in, not that :id is theirs. Without this check any
 * signed-in user could read, add or delete another person's favorites and saved searches by putting that person's id in
 * the URL. The token holds the Supabase id and :id is our own User.id, so the two are matched through the User row.
 *
 * A missing user gets the same 403 as someone else's id, so the route cannot be used to test which ids exist.
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {import('express').NextFunction} next - Express next function
 * @returns {Promise<void>}
 */
export const requireSelfUser = async (req, res, next) => {
    try {
        const user = await prisma.user.findUnique({
            where: { id: req.params.id },
            select: { supabaseUserId: true, email: true },
        })
        return next(isTokenOwner(req.user, user) ? undefined : createError(403, "Forbidden"))
    } catch (error) {
        return next(error)
    }
}
