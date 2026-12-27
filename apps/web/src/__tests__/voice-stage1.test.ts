import { describe, expect, it } from "vitest";
import { extractSessionConstraints } from "../lib/genie";
import {
  createVoiceRecognitionController,
  mapSpeechRecognitionError,
  shouldAutoSendVoiceTranscript,
  type SpeechRecognitionLike,
  type VoiceInputState,
} from "../lib/voice";

class MockSpeechRecognition implements SpeechRecognitionLike {
  lang = "en-IN";
  continuous = false;
  interimResults = true;
  maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  onresult: SpeechRecognitionLike["onresult"] = null;
  static lastInstance: MockSpeechRecognition | null = null;

  constructor() {
    MockSpeechRecognition.lastInstance = this;
  }
  start() {
    this.onstart?.();
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.onend?.();
  }
}

describe("Voice Stage 1: Push-to-talk Input, Errors & Transcript Normalization", () => {
  it("reports unsupported browser cleanly and falls back to typing", () => {
    const states: VoiceInputState[] = [];
    const errors: Array<{ msg: string; code: string }> = [];
    const ctrl = createVoiceRecognitionController({
      ctor: null,
      lang: "en-IN",
      onStateChange: (s) => states.push(s),
      onTranscript: () => {},
      onError: (msg, code) => errors.push({ msg, code }),
    });

    expect(ctrl.getState()).toBe("unsupported");
    expect(ctrl.start()).toBe(false);
    expect(errors[0]?.code).toBe("unsupported");
    expect(errors[0]?.msg).toContain("type");
  });

  it("handles permission denied and no-speech errors cleanly", () => {
    const states: VoiceInputState[] = [];
    const errors: string[] = [];
    const transcripts: string[] = [];

    const ctrl = createVoiceRecognitionController({
      ctor: MockSpeechRecognition,
      lang: "hi-IN",
      onStateChange: (s) => states.push(s),
      onTranscript: (ev) => transcripts.push(ev.transcript),
      onError: (msg) => errors.push(msg),
    });

    expect(ctrl.start()).toBe(true);
    expect(MockSpeechRecognition.lastInstance?.lang).toBe("hi-IN");
    expect(ctrl.getState()).toBe("listening");

    MockSpeechRecognition.lastInstance?.onerror?.({ error: "not-allowed" });
    expect(ctrl.getState()).toBe("error");
    expect(errors[0]).toBe(mapSpeechRecognitionError("not-allowed"));

    ctrl.start();
    MockSpeechRecognition.lastInstance?.onerror?.({ error: "no-speech" });
    expect(errors[1]).toBe(mapSpeechRecognitionError("no-speech"));

    ctrl.start();
    MockSpeechRecognition.lastInstance?.onresult?.({
      resultIndex: 0,
      results: [
        Object.assign(
          [{ transcript: "bina moongfali ke paneer", confidence: 0.92 }],
          { isFinal: true }
        ),
      ],
    });
    expect(transcripts[0]).toBe("bina moongfali ke paneer");
    ctrl.stop();
    expect(ctrl.getState()).toBe("idle");
  });

  it("blocks auto-send when constraints, confirmation, or low confidence are present", () => {
    expect(
      shouldAutoSendVoiceTranscript({
        transcript: "show biryani restaurants",
        confidence: 0.9,
        autoSendEnabled: false,
        hasNewConstraints: false,
        looksLikeConfirmation: false,
      })
    ).toBe(false);

    expect(
      shouldAutoSendVoiceTranscript({
        transcript: "show biryani restaurants",
        confidence: 0.9,
        autoSendEnabled: true,
        hasNewConstraints: false,
        looksLikeConfirmation: false,
      })
    ).toBe(true);

    expect(
      shouldAutoSendVoiceTranscript({
        transcript: "bina moongfali ke biryani",
        confidence: 0.9,
        autoSendEnabled: true,
        hasNewConstraints: true,
        looksLikeConfirmation: false,
      })
    ).toBe(false);

    expect(
      shouldAutoSendVoiceTranscript({
        transcript: "haan kar do",
        confidence: 0.95,
        autoSendEnabled: true,
        hasNewConstraints: false,
        looksLikeConfirmation: true,
      })
    ).toBe(false);

    expect(
      shouldAutoSendVoiceTranscript({
        transcript: "show dosa",
        confidence: 0.4,
        autoSendEnabled: true,
        hasNewConstraints: false,
        looksLikeConfirmation: false,
      })
    ).toBe(false);
  });

  it("extracts constraints from Roman, Devanagari, and mixed voice transcripts", () => {
    const roman = extractSessionConstraints([
      "bina moongfali ke pure veg 300 ke andar 30 min mein",
    ]);
    expect(roman.excludedAllergens).toContain("peanut");
    expect(roman.diet).toBe("veg");
    expect(roman.maxTotalRupees).toBe(300);
    expect(roman.maxEtaMinutes).toBe(30);

    const devanagari = extractSessionConstraints(["मूंगफली मत डालना दूध नहीं चाहिए"]);
    expect(devanagari.excludedAllergens).toContain("peanut");
    expect(devanagari.excludedAllergens).toContain("dairy");

    const mixed = extractSessionConstraints(["jain khana no kaju under 400"]);
    expect(mixed.diet).toBe("jain");
    expect(mixed.excludedAllergens).toContain("tree_nut");
    expect(mixed.maxTotalRupees).toBe(400);
  });
});
