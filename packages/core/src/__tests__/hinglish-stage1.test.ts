import { describe, expect, it } from "vitest";
import {
  checkDishAllowed,
  normalizeAllergen,
  normalizeHinglishText,
} from "../index.js";

describe("Hinglish Stage 1: Normalizer, Lexicon & Allergen Synonym Wiring", () => {
  it.each([
    ["Nahiii!!!", "nahi"],
    ["NHI??", "nahi"],
    ["Haaaan...", "haan"],
    ["hn", "haan"],
    ["Mungfali, Café!", "moongfali cafe"],
    ["मूंगफली!", "मूंगफली"],
    ["गेहूं और दूध", "गेहूं और दूध"],
  ])("normalizeHinglishText(%j) -> %j", (input, expected) => {
    expect(normalizeHinglishText(input)).toBe(expected);
  });

  it.each([
    // peanut
    ["moongfali", "peanut"],
    ["mungfali", "peanut"],
    ["moongphali", "peanut"],
    ["singdana", "peanut"],
    ["groundnut", "peanut"],
    ["मूंगफली", "peanut"],
    // dairy
    ["doodh", "dairy"],
    ["dudh", "dairy"],
    ["dahi", "dairy"],
    ["malai", "dairy"],
    ["ghee", "dairy"],
    ["paneer", "dairy"],
    ["दूध", "dairy"],
    ["दही", "dairy"],
    // gluten
    ["gehu", "gluten"],
    ["gehun", "gluten"],
    ["atta", "gluten"],
    ["maida", "gluten"],
    ["गेहूं", "gluten"],
    // shellfish
    ["jhinga", "shellfish"],
    ["prawn", "shellfish"],
    ["kekda", "shellfish"],
    ["झींगा", "shellfish"],
    // tree_nut
    ["kaju", "tree_nut"],
    ["badam", "tree_nut"],
    ["pista", "tree_nut"],
    ["akhrot", "tree_nut"],
    ["काजू", "tree_nut"],
    ["बादाम", "tree_nut"],
    // egg
    ["anda", "egg"],
    ["ande", "egg"],
    ["अंडा", "egg"],
    // soy
    ["soy", "soy"],
    ["soya", "soy"],
    ["सोया", "soy"],
  ])("maps Hinglish/Devanagari variant %j -> canonical %j", (variant, canonical) => {
    expect(normalizeAllergen(variant)).toBe(canonical);
  });

  it.each([
    // 6+ letter fuzzy matches (edit distance 1)
    ["moongfli", "peanut"],
    ["peanutt", "peanut"],
    ["shllfish", "shellfish"],
    ["almnds", "tree_nut"],
    ["casheww", "tree_nut"],
    ["paneerr", "dairy"],
    ["paaneer", "dairy"],
  ])("fuzzy-matches 6+ letter typo %j -> %j", (typo, canonical) => {
    expect(normalizeAllergen(typo)).toBe(canonical);
  });

  it.each([
    // Ordinary words & short words (<6 letters) must NOT false-positive
    "rice",
    "roti",
    "dal",
    "chana",
    "palak",
    "jeera",
    "pasta", // must NOT match 5-letter "pista"
    "cane",
    "dosa",
    "idli",
    "tea",
    "coffee",
  ])("does not false-positive ordinary word %j as an allergen", (word) => {
    const norm = normalizeAllergen(word);
    expect([
      "peanut",
      "dairy",
      "gluten",
      "shellfish",
      "tree_nut",
      "egg",
      "soy",
    ]).not.toContain(norm);
  });

  it("checkDishAllowed blocks dishes using Hinglish & Devanagari allergens", () => {
    const peanutDish = {
      id: "d1",
      name: "Peanut Chutney",
      vegType: "veg",
      jainFriendly: true,
      allergens: ["peanut"],
    };
    const dairyDish = {
      id: "d2",
      name: "Paneer Tikka",
      vegType: "veg",
      jainFriendly: false,
      allergens: ["dairy"],
    };

    expect(
      checkDishAllowed({ diet: "veg", allergens: ["मूंगफली"] }, null, peanutDish).allowed
    ).toBe(false);
    expect(
      checkDishAllowed({ diet: "veg", allergens: [] }, { excludedAllergens: ["doodh"] }, dairyDish)
        .allowed
    ).toBe(false);
  });
});
