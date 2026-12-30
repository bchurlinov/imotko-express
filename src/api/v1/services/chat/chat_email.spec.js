import assert from "node:assert/strict"
import test, { mock } from "node:test"
import prisma from "#database/client.js"
import { sendChatNewMessageEmail } from "./chat_email.service.js"

// SELLER(IMO-9): Bojan asked for no emails about buyers' messages to Imotko; the badge in the admin menu is the alert.
// The seller profile has its emails off, and no test protected that rule. Without it every buyer's message from the
// mobile app would look for a person to email.
test("a buyer's message to Imotko sends no email", async t => {
    const logged = mock.method(console, "info", () => {})
    t.after(() => mock.restoreAll())
    prisma.conversationParticipant.findUnique = async () => ({
        id: "p-agency",
        userId: null,
        agencyId: "imotko-seller",
        assignedMemberId: null,
        agency: { emailNotificationsEnabled: false },
        user: null,
        conversation: { id: "c1", kind: "AGENCY_INQUIRY", propertySnapshot: null, participants: [] },
    })

    assert.equal(await sendChatNewMessageEmail("p-agency"), false)
    assert.deepEqual(logged.mock.calls[0].arguments[1], {
        participantId: "p-agency",
        outcome: "skipped",
        reason: "agency-notifications-off",
    })
})
