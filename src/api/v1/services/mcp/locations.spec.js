import assert from "node:assert/strict"
import test from "node:test"
import { findLocationValues, toLocationLabel, toStoredLocationNames } from "./locations.js"

test("a city is found by its label in any language or by its stored value", () => {
    for (const text of ["Охрид", "охрид", "Ohrid", " ohrid "])
        assert.deepEqual(findLocationValues(text), ["ohrid"], text)
    for (const text of ["Demir Kapija", "demir_kapija", "Демир Капија"]) {
        assert.deepEqual(findLocationValues(text), ["demir_kapija"], text)
    }
})

test("Skopje includes all its municipalities", () => {
    const values = findLocationValues("Скопје")
    assert.equal(values[0], "skopje")
    assert.ok(values.includes("skopje-aerodrom"))
    assert.ok(values.includes("skopje-skopje_centar"))
    assert.equal(values.length, 11)
})

test("a municipality is found with or without its city", () => {
    for (const text of ["Гази Баба", "Gazi Baba", "gazi_baba", "Скопје - Гази Баба", "Skopje Gazi Baba"]) {
        assert.deepEqual(findLocationValues(text), ["skopje-gazi_baba"], text)
    }
})

test("Центар is the municipality of Skopje, not Центар Жупа", () => {
    assert.deepEqual(findLocationValues("Центар"), ["skopje-skopje_centar"])
})

test("unknown text and SQL wildcards match nothing", () => {
    for (const text of ["Nowhere", "%", "_", "-", "ско"]) assert.deepEqual(findLocationValues(text), [], text)
})

test("listings store only the municipality, foreign values keep their hyphen", () => {
    assert.deepEqual(toStoredLocationNames(["skopje", "skopje-gazi_baba", "bajina-basta"]), [
        "skopje",
        "gazi_baba",
        "bajina-basta",
    ])
})

test("stored names and lead values become Macedonian labels, unknown ones stay as they are", () => {
    assert.equal(toLocationLabel("gazi_baba"), "Скопје - Гази Баба")
    assert.equal(toLocationLabel("skopje-gazi_baba"), "Скопје - Гази Баба")
    assert.equal(toLocationLabel("ohrid"), "Охрид")
    assert.equal(toLocationLabel("old place"), "old place")
    assert.equal(toLocationLabel(null), null)
})
