import assert from "node:assert/strict"
import test from "node:test"
import { createAppraisalEmailTemplate } from "./appraisal_email_template.js"
import { createContactEmailTemplate } from "./contact_email_template.js"

const attack = `<img src=x onerror="alert(1)">`
const agency = { name: "Delta" }

test("contact email shows visitor HTML as text", () => {
    const fields = ["name", "email", "phone", "subject", "message", "propertyId", "propertyName"]
    const html = createContactEmailTemplate(Object.fromEntries(fields.map(field => [field, attack])), agency)
    assert.equal(html.includes("<img"), false)
    assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"))
})

test("contact email links only http(s) property addresses", () => {
    const base = { name: "Ana", phone: "070123456", propertyId: "p1", propertyName: "Stan" }
    const safe = createContactEmailTemplate({ ...base, propertyUrl: "https://delta.mk/nedviznini/stan/p1" }, agency)
    assert.ok(safe.includes('href="https://delta.mk/nedviznini/stan/p1"'))
    const unsafe = createContactEmailTemplate({ ...base, propertyUrl: "javascript:alert(1)//" }, agency)
    assert.equal(unsafe.includes("javascript:"), false)
    assert.ok(unsafe.includes("Stan (#p1)"))
})

test("contact email keeps normal text and leaves out empty optional fields", () => {
    const html = createContactEmailTemplate({ name: "Ана Петрова", phone: "+389 70 123 456" }, agency)
    assert.ok(html.includes("Ана Петрова"))
    assert.ok(html.includes('href="tel:+389 70 123 456"'))
    assert.equal(html.includes("Е-пошта:"), false)
    assert.equal(html.includes("undefined"), false)
})

test("appraisal email shows visitor HTML as text", () => {
    const fields = ["name", "email", "phone", "message", "location", "category", "propertyType", "helpWith"]
    const html = createAppraisalEmailTemplate(Object.fromEntries(fields.map(field => [field, attack])), {
        name: attack,
    })
    assert.equal(html.includes("<img"), false)
})

test("appraisal email keeps labels, price and the empty state", () => {
    const html = createAppraisalEmailTemplate({ name: "Ана", phone: "070", helpWith: "selling", price: 90000 }, agency)
    assert.ok(html.includes("Продажба"))
    assert.match(html, /90[.,\s]?000/)
    const empty = createAppraisalEmailTemplate({ name: "Ана", phone: "070" }, agency)
    assert.ok(empty.includes("Нема дополнителни детали"))
    assert.equal(empty.includes("undefined"), false)
})
