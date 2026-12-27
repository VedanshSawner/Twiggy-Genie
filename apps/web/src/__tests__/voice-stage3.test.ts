import { describe, expect, it } from "vitest";
import type { LanguageModel, UIMessage } from "ai";
import {
  evaluateOrderingGateWithClassifier,
  extractSessionConstraints,
} from "../lib/genie";
import {
  buildConstraintReadback,
  buildPreviewReadback,
  evaluateVoiceConfidence,
} from "../lib/voice";

function mockClassifier(intent: "confirm" | "edit" | "other", confidence = 0.95): LanguageModel {
  return {
    specificationVersion: "v3",
    provider: "mock",
    modelId: "mock-voice-cls",
    supportedUrls: {},
    async doGenerate() {
      return {
        content: [{ type: "text" as const, text: JSON.stringify({ intent, confidence }) }],
        finishReason: { unified: "stop" as const, raw: "stop" },
        usage: {
          inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
        warnings: [],
      };
    },
    async doStream() {
      throw new Error("not used");
    },
  } as unknown as LanguageModel;
}

function makePreviewHistory(totalPaise = 35000, requiresReconfirmation = false): UIMessage[] {
  return [
    { id: "u1", role: "user", parts: [{ type: "text", text: "order paneer" }] },
    {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-preview_order",
          toolCallId: "tc1",
          state: "output-available",
          input: {},
          output: {
            structuredContent: {
              confirmationId: "conf_voice",
              totalPaise,
              requiresReconfirmation,
            },
          },
        },
      ],
    },
  ] as unknown as UIMessage[];
}

describe("Voice Stage 3: Spoken Safety Loop", () => {
  it("builds clear constraint and preview readbacks", () => {
    const cRb = buildConstraintReadback({
      diet: "veg",
      excludedAllergens: ["peanut"],
      maxTotalRupees: 400,
      maxEtaMinutes: 30,
    });
    expect(cRb).toContain("veg");
    expect(cRb).toContain("peanut");
    expect(cRb).toContain("400 rupees");
    expect(cRb).toContain("30 minutes");

    const pRb = buildPreviewReadback({
      restaurantName: "Dosa Plaza",
      items: [{ dishName: "Masala Dosa", quantity: 2 }],
      totalPaise: 32000,
      etaMinutes: 25,
    });
    expect(pRb).toContain("Dosa Plaza");
    expect(pRb).toContain("2 Masala Dosa");
    expect(pRb).toContain("320 rupees");
    expect(pRb).toContain("25 minutes");
    expect(pRb).toContain("Should I place this order?");

    const highRb = buildPreviewReadback({
      restaurantName: "Royal Feast",
      items: [{ dishName: "Family Combo", quantity: 3 }],
      totalPaise: 240000,
      requiresReconfirmation: true,
    });
    expect(highRb).toContain("Confirm button");
  });

  it("allows spoken 'haan kar do' ONLY when readback was delivered and confidence is high", async () => {
    const messages = [
      ...makePreviewHistory(35000, false),
      { id: "u2", role: "user", parts: [{ type: "text", text: "haan kar do" }] },
    ] as unknown as UIMessage[];

    // Missing readback -> blocked
    const noReadback = await evaluateOrderingGateWithClassifier(
      messages,
      mockClassifier("confirm", 0.95),
      { source: "voice", confidence: 0.92, readbackDelivered: false }
    );
    expect(noReadback.canPlaceOrder).toBe(false);

    // Low confidence -> treated as other, blocked
    const lowConf = await evaluateOrderingGateWithClassifier(
      messages,
      mockClassifier("confirm", 0.95),
      { source: "voice", confidence: 0.45, readbackDelivered: true }
    );
    expect(lowConf.canPlaceOrder).toBe(false);

    // Empty transcript -> blocked
    const emptyMsgs = [
      ...makePreviewHistory(35000, false),
      { id: "u2", role: "user", parts: [{ type: "text", text: "   " }] },
    ] as unknown as UIMessage[];
    const emptyRes = await evaluateOrderingGateWithClassifier(
      emptyMsgs,
      mockClassifier("confirm", 0.95),
      { source: "voice", confidence: 0.95, readbackDelivered: true }
    );
    expect(emptyRes.canPlaceOrder).toBe(false);

    // Valid readback + high confidence + classifier confirm -> allowed
    const ok = await evaluateOrderingGateWithClassifier(
      messages,
      mockClassifier("confirm", 0.95),
      { source: "voice", confidence: 0.92, readbackDelivered: true }
    );
    expect(ok.canPlaceOrder).toBe(true);
  });

  it("treats 'haan par kam spicy' as edit and blocks place_order", async () => {
    const messages = [
      ...makePreviewHistory(35000, false),
      { id: "u2", role: "user", parts: [{ type: "text", text: "haan par kam spicy" }] },
    ] as unknown as UIMessage[];

    const gate = await evaluateOrderingGateWithClassifier(
      messages,
      mockClassifier("confirm", 0.99),
      { source: "voice", confidence: 0.95, readbackDelivered: true }
    );
    expect(gate.canPlaceOrder).toBe(false);
  });

  it("never drops an allergen restriction when a later transcript omits it", () => {
    const constraints = extractSessionConstraints([
      "bina moongfali ke paneer",
      "paneer tikka lao", // misheard/later turn omits moongfali
    ]);
    expect(constraints.excludedAllergens).toContain("peanut");
  });

  it("blocks spoken confirmation above Rs 2,000 (only Confirm button works)", async () => {
    const history = makePreviewHistory(240000, true);
    const spokenMessages = [
      ...history,
      { id: "u2", role: "user", parts: [{ type: "text", text: "haan kar do" }] },
      { id: "a2", role: "assistant", parts: [{ type: "text", text: "Please confirm again." }] },
      { id: "u3", role: "user", parts: [{ type: "text", text: "yes" }] },
    ] as unknown as UIMessage[];

    const spokenGate = await evaluateOrderingGateWithClassifier(
      spokenMessages,
      mockClassifier("confirm", 0.99),
      { source: "voice", confidence: 0.98, readbackDelivered: true }
    );
    expect(spokenGate.canPlaceOrder).toBe(false);
    expect(spokenGate.reason).toContain("Confirm button");

    // Button click on the second confirmation unlocks it
    const buttonGate = await evaluateOrderingGateWithClassifier(
      spokenMessages,
      mockClassifier("confirm", 0.99),
      { source: "button", readbackDelivered: true }
    );
    expect(buttonGate.canPlaceOrder).toBe(true);

    expect(evaluateVoiceConfidence(undefined, "yes").ok).toBe(false);
    expect(evaluateVoiceConfidence(Number.NaN, "yes").ok).toBe(false);
  });
});
