// Pure helpers for the AI job's content revision, shared by the worker (no database import, so specs stay light).

export const contentBaselineMs = property => (property.contentUpdatedAt ?? property.updatedAt).getTime()

// True when the row still holds the content the job was queued for. The second case is a save by a writer that does
// not stamp contentUpdatedAt (the old web during a DB -> Express -> web rollout): there updatedAt is the revision.
export const isCurrentRevision = (property, baselineMs) => {
    if (contentBaselineMs(property) === baselineMs) return true
    return (
        property.updatedAt.getTime() === baselineMs &&
        (!property.contentUpdatedAt || property.contentUpdatedAt.getTime() < baselineMs)
    )
}
