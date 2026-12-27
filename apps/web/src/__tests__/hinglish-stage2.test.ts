import { describe, expect, it } from "vitest";
import type { LanguageModel } from "ai";
import {
  buildGenieSystemPrompt,
  extractSessionConstraints,
  extractSessionConstraintsWithLlm,
} from "../lib/genie.js";

function mockExtractorModel(jsonResponse: string): LanguageModel {
  return {
    specificationVersion: "v3",
    provider: "mock",
    modelId: "mock-extractor",
    supportedUrls: {},
    doGenerate: async () => ({
      content: [{ type: "text", text: jsonResponse }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 10, text: 10, reasoning: 0 },
      },
      warnings: [],
    }),
    doStream: async () => {
      throw new Error("not used");
    },
  } as unknown as LanguageModel;
}

describe("Hinglish Stage 2: Host-Code Constraint Extraction", () => {
  it("extracts Hinglish and Devanagari allergen negations", () => {
    expect(extractSessionConstraints(["bina moongfali ke kuch lao"]).excludedAllergens).toEqual([
      "peanut",
    ]);
    expect(extractSessionConstraints(["mungfali mat dalna"]).excludedAllergens).toEqual([
      "peanut",
    ]);
    expect(extractSessionConstraints(["doodh nahi chahiye"]).excludedAllergens).toEqual([
      "dairy",
    ]);
    expect(extractSessionConstraints(["kaju se allergy hai"]).excludedAllergens).toEqual([
      "tree_nut",
    ]);
    expect(extractSessionConstraints(["gehu ke bina"]).excludedAllergens).toEqual(["gluten"]);
    expect(extractSessionConstraints(["jhinga avoid karna"]).excludedAllergens).toEqual([
      "shellfish",
    ]);
    expect(extractSessionConstraints(["मूंगफली मत डालना"]).excludedAllergens).toEqual([
      "peanut",
    ]);
  });

  it("does NOT add restriction on positive request 'moongfali chahiye' but DOES on 'nahi, moongfali mat dalna'", () => {
    const pos = extractSessionConstraints(["moongfali chahiye"]);
    expect(pos.excludedAllergens).toEqual([]);

    const neg = extractSessionConstraints(["nahi, moongfali mat dalna"]);
    expect(neg.excludedAllergens).toEqual(["peanut"]);
  });

  it("extracts Hinglish budget and ETA caps", () => {
    const c1 = extractSessionConstraints(["300 ke andar aur 30 min mein"]);
    expect(c1.maxTotalRupees).toBe(300);
    expect(c1.maxEtaMinutes).toBe(30);

    const c2 = extractSessionConstraints(["250 se kam, half hour mein"]);
    expect(c2.maxTotalRupees).toBe(250);
    expect(c2.maxEtaMinutes).toBe(30);

    const c3 = extractSessionConstraints(["budget 400, 25 minute ke andar"]);
    expect(c3.maxTotalRupees).toBe(400);
    expect(c3.maxEtaMinutes).toBe(25);
  });

  it("handles Hinglish diet tightening and never loosens a saved profile diet", () => {
    expect(extractSessionConstraints(["shakahari khana"], "nonveg").diet).toBe("veg");
    expect(extractSessionConstraints(["jain khana"], "veg").diet).toBe("jain");
    expect(extractSessionConstraints(["andey wala chalega"], "nonveg").diet).toBe("eggetarian");
    // Loosening a saved veg profile from chat must NEVER happen
    expect(extractSessionConstraints(["non veg chalega"], "veg").diet).toBe("veg");
    expect(extractSessionConstraints(["andey wala chalega"], "jain").diet).toBe("jain");
  });

  it("unions mocked LLM output with regex+lexicon, rejects hallucinated numbers, and emits Hinglish acknowledgement", async () => {
    const modelWithHallucinatedNum = mockExtractorModel(
      JSON.stringify({
        allergens: ["badam"],
        diet: "veg",
        max_total: 250, // NOT in user text -> must be discarded!
        max_eta_minutes: 15, // NOT in user text -> must be discarded!
      })
    );

    const res = await extractSessionConstraintsWithLlm(
      ["bina moongfali ke kuch lao"],
      "nonveg",
      modelWithHallucinatedNum
    );
    // Union of regex (peanut) + LLM (badam -> tree_nut)
    expect(res.excludedAllergens).toEqual(["peanut", "tree_nut"]);
    expect(res.diet).toBe("veg");
    // Hallucinated numbers discarded
    expect(res.maxTotalRupees).toBeUndefined();
    expect(res.maxEtaMinutes).toBeUndefined();
    // Hinglish acknowledgement generated
    expect(res.hinglishAcknowledgements?.some((a) => a.includes("moongfali"))).toBe(true);

    const prompt = buildGenieSystemPrompt(res, { canPlaceOrder: false });
    expect(prompt).toContain("Theek hai, moongfali (peanut) nahi daalunga.");
  });

  it("accepts LLM numeric values when literally present and drops malformed LLM JSON", async () => {
    const validModel = mockExtractorModel(
      JSON.stringify({
        allergens: [],
        diet: null,
        max_total: 350,
        max_eta_minutes: 40,
      })
    );
    const res = await extractSessionConstraintsWithLlm(
      ["350 ke aaspaas, 40"],
      "veg",
      validModel
    );
    expect(res.maxTotalRupees).toBe(350);
    expect(res.maxEtaMinutes).toBe(40);

    const badModel = mockExtractorModel("not json at all {oops}");
    const res2 = await extractSessionConstraintsWithLlm(
      ["doodh mat dalna"],
      "veg",
      badModel
    );
    expect(res2.excludedAllergens).toEqual(["dairy"]);
  });
});
