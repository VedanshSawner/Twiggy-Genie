import { describe, expect, it } from "vitest";
import type { LanguageModel, UIMessage } from "ai";
import {
  buildGatedToolset,
  classifyConfirmationWithLlm,
  evaluateOrderingGateWithClassifier,
  hasEditMarker,
  isPureConfirmation,
} from "../lib/genie.js";

function userMsg(id: string, text: string): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

function previewMsg(
  id: string,
  confirmationId: string,
  totalPaise: number,
  requiresReconfirmation = false
): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [
      {
        type: "tool-preview_order",
        toolCallId: `tc_${id}`,
        state: "output-available",
        input: {},
        output: {
          structuredContent: {
            confirmationId,
            totalPaise,
            requiresReconfirmation,
          },
        },
      } as unknown as UIMessage["parts"][number],
    ],
  };
}

function mockClassifier(responseText: string, shouldThrow = false): LanguageModel {
  return {
    specificationVersion: "v3",
    provider: "mock",
    modelId: "mock-classifier",
    supportedUrls: {},
    doGenerate: async () => {
      if (shouldThrow) throw new Error("classifier timeout");
      return {
        content: [{ type: "text", text: responseText }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 10, text: 10, reasoning: 0 },
        },
        warnings: [],
      };
    },
    doStream: async () => {
      throw new Error("not used");
    },
  } as unknown as LanguageModel;
}

describe("Hinglish Stage 3: Strict Ordering Gate & Confirmation Classifier", () => {
  it.each([
    "haan kar do",
    "hn kar do",
    "han kar do",
    "theek hai bhej do",
    "thik hai bhej do",
    "order kar do",
    "हाँ कर दो",
  ])("allows unambiguous Hinglish/Devanagari confirm %j when classifier says confirm", async (phrase) => {
    expect(hasEditMarker(phrase)).toBe(false);
    const model = mockClassifier('{"intent":"confirm","confidence":0.95}');
    const gate = await evaluateOrderingGateWithClassifier(
      [userMsg("1", "biryani lao"), previewMsg("2", "conf_1", 35000), userMsg("3", phrase)],
      model
    );
    expect(gate.canPlaceOrder).toBe(true);
  });

  it.each([
    "haan par do kar do",
    "ok but kam spicy",
    "theek hai lekin extra raita",
    "confirm magar 2 plate",
    "हाँ पर दो कर दो",
    "badal do",
    "hata do",
  ])("blocks edit/mixed phrase %j even if classifier mistakenly returns confirm", async (phrase) => {
    expect(hasEditMarker(phrase)).toBe(true);
    const recklessClassifier = mockClassifier('{"intent":"confirm","confidence":0.99}');
    const gate = await evaluateOrderingGateWithClassifier(
      [userMsg("1", "biryani lao"), previewMsg("2", "conf_1", 35000), userMsg("3", phrase)],
      recklessClassifier
    );
    expect(gate.canPlaceOrder).toBe(false);
  });

  it("fails closed to 'other' on classifier error, malformed output, or low confidence", async () => {
    const throwingModel = mockClassifier("", true);
    expect(await classifyConfirmationWithLlm("haan kar do", true, throwingModel)).toBe("other");

    const badJsonModel = mockClassifier("not json");
    expect(await classifyConfirmationWithLlm("haan kar do", true, badJsonModel)).toBe("other");

    const lowConfModel = mockClassifier('{"intent":"confirm","confidence":0.45}');
    expect(await classifyConfirmationWithLlm("shayaad haan", true, lowConfModel)).toBe("other");
  });

  it("keeps English fast path and blocks place_order when a mock model tries to skip confirmation", async () => {
    expect(isPureConfirmation("yes")).toBe(true);
    expect(isPureConfirmation("yes but make it two")).toBe(false);

    const model = mockClassifier('{"intent":"confirm","confidence":0.99}');
    // No prior preview_order -> blocked
    const gateNoPreview = await evaluateOrderingGateWithClassifier(
      [userMsg("1", "haan kar do")],
      model
    );
    expect(gateNoPreview.canPlaceOrder).toBe(false);

    // Build toolset with closed gate -> place_order is removed
    const fakeMcpTools = {
      search_restaurants: { execute: async () => ({}) },
      place_order: { execute: async () => ({ placed: true }) },
    } as unknown as Parameters<typeof buildGatedToolset>[0];

    const gated = buildGatedToolset(fakeMcpTools, { excludedAllergens: [] }, gateNoPreview);
    expect(gated.place_order).toBeUndefined();
    expect(gated.search_restaurants).toBeDefined();
  });

  it("requires 2nd explicit confirmation above Rs 2,000 in Hinglish too", async () => {
    const model = mockClassifier('{"intent":"confirm","confidence":0.95}');
    const first = await evaluateOrderingGateWithClassifier(
      [userMsg("1", "10 biryani"), previewMsg("2", "conf_hi", 250000, true), userMsg("3", "haan kar do")],
      model
    );
    expect(first.canPlaceOrder).toBe(false);
    expect(first.requiresReconfirmation).toBe(true);

    const second = await evaluateOrderingGateWithClassifier(
      [
        userMsg("1", "10 biryani"),
        previewMsg("2", "conf_hi", 250000, true),
        userMsg("3", "haan kar do"),
        { id: "4", role: "assistant", parts: [{ type: "text", text: "Confirm again?" }] },
        userMsg("5", "theek hai bhej do"),
      ],
      model
    );
    expect(second.canPlaceOrder).toBe(true);
  });
});
