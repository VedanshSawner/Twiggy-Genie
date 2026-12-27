import { describe, expect, it } from "vitest";
import {
  createSpeechOutputController,
  loadVoiceOutputEnabled,
  saveVoiceOutputEnabled,
  splitCompletedSentences,
  toSpeakableSummary,
  VOICE_OUTPUT_STORAGE_KEY,
  type StorageLike,
} from "../lib/voice";

describe("Voice Stage 2: Speakable Summary, Streaming TTS & Controls", () => {
  it("defaults voice output to OFF and persists preference in storage", () => {
    const store = new Map<string, string>();
    const storage: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };

    expect(loadVoiceOutputEnabled(storage)).toBe(false);
    saveVoiceOutputEnabled(true, storage);
    expect(store.get(VOICE_OUTPUT_STORAGE_KEY)).toBe("true");
    expect(loadVoiceOutputEnabled(storage)).toBe(true);
    saveVoiceOutputEnabled(false, storage);
    expect(loadVoiceOutputEnabled(storage)).toBe(false);
  });

  it("strips tool traces, URLs, JSON blocks, and speaks prices as rupees", () => {
    const raw = [
      'Your total is ₹349 and delivery is Rs. 40.',
      'See https://example.com/menu?id=123 for details.',
      '```json\n{"confirmationId":"conf_1","totalPaise":38900}\n```',
      'tool-preview_order (output-available)',
      '{"structuredContent":{"secret":"hide"}}',
    ].join(" ");

    const summary = toSpeakableSummary(raw);
    expect(summary).toContain("349 rupees");
    expect(summary).toContain("40 rupees");
    expect(summary).not.toContain("https://");
    expect(summary).not.toContain("confirmationId");
    expect(summary).not.toContain("tool-preview_order");
    expect(summary).not.toContain("structuredContent");
    expect(summary).not.toContain("```");
  });

  it("splits completed sentences for streaming speech and supports mute/stop", () => {
    const split = splitCompletedSentences("Hello! Your cart has 2 dosas. Total is");
    expect(split.sentences).toEqual(["Hello!", "Your cart has 2 dosas."]);
    expect(split.remainder).toBe("Total is");

    const spoken: string[] = [];
    let cancelled = 0;
    const synth = {
      speak: (u: { text: string }) => spoken.push(u.text),
      cancel: () => {
        cancelled++;
      },
    };

    const ctrl = createSpeechOutputController(synth, false);
    // Muted by default -> nothing spoken
    ctrl.pushFullStreamingText("Hello! This should not speak.");
    expect(spoken).toEqual([]);

    ctrl.setEnabled(true);
    ctrl.pushFullStreamingText("Found Spice Hub.");
    expect(spoken).toEqual(["Found Spice Hub."]);

    ctrl.pushFullStreamingText("Found Spice Hub. Total is ₹250");
    expect(spoken).toEqual(["Found Spice Hub."]);

    ctrl.flushStreamingText();
    expect(spoken).toEqual(["Found Spice Hub.", "Total is 250 rupees"]);

    ctrl.stop();
    expect(cancelled).toBeGreaterThanOrEqual(1);
  });
});
