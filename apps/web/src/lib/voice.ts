import type { Diet } from "@twiggy/core/safety";

export const VOICE_LANGS = ["en-IN", "hi-IN"] as const;
export type VoiceLang = (typeof VOICE_LANGS)[number];

export type VoiceInputState = "idle" | "listening" | "error" | "unsupported";
export const VOICE_OUTPUT_STORAGE_KEY = "tg_voice_output_enabled";
export const MIN_VOICE_CONFIDENCE = 0.75;

export interface VoiceTranscriptEvent {
  transcript: string;
  confidence: number;
  isFinal: boolean;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onresult: ((event: {
    resultIndex?: number;
    results: ArrayLike<{
      isFinal: boolean;
      length: number;
      [idx: number]: { transcript: string; confidence?: number };
    }>;
  }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export function getSpeechRecognitionCtor(
  target: Record<string, unknown> | undefined = typeof window !== "undefined"
    ? (window as unknown as Record<string, unknown>)
    : undefined
): SpeechRecognitionCtor | null {
  if (!target) return null;
  const ctor = target.SpeechRecognition ?? target.webkitSpeechRecognition;
  return typeof ctor === "function" ? (ctor as SpeechRecognitionCtor) : null;
}

export function mapSpeechRecognitionError(code: string | undefined): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone permission denied. Please type your message instead.";
    case "no-speech":
      return "No speech detected. Try again or type your message.";
    case "audio-capture":
      return "No microphone found. Please type your message instead.";
    case "network":
      return "Speech recognition network error. Please type your message instead.";
    case "aborted":
      return "Listening stopped.";
    case "unsupported":
      return "Voice input is not supported in this browser. Please type your message instead.";
    default:
      return "Voice input failed. Please type your message instead.";
  }
}

export interface VoiceControllerOptions {
  ctor: SpeechRecognitionCtor | null;
  lang: VoiceLang;
  onStateChange: (state: VoiceInputState) => void;
  onTranscript: (event: VoiceTranscriptEvent) => void;
  onError: (message: string, code: string) => void;
}

export function createVoiceRecognitionController(opts: VoiceControllerOptions) {
  let lang: VoiceLang = opts.lang;
  let state: VoiceInputState = opts.ctor ? "idle" : "unsupported";
  let recognition: SpeechRecognitionLike | null = null;

  function setState(next: VoiceInputState) {
    state = next;
    opts.onStateChange(next);
  }

  function start() {
    if (!opts.ctor) {
      setState("unsupported");
      opts.onError(mapSpeechRecognitionError("unsupported"), "unsupported");
      return false;
    }
    try {
      stop();
      const rec = new opts.ctor();
      recognition = rec;
      rec.lang = lang;
      rec.continuous = false;
      rec.interimResults = true;
      rec.maxAlternatives = 1;

      rec.onstart = () => setState("listening");
      rec.onend = () => {
        if (state === "listening") setState("idle");
      };
      rec.onerror = (ev) => {
        const code = ev.error || "unknown";
        if (code === "aborted") {
          setState("idle");
          return;
        }
        setState("error");
        opts.onError(mapSpeechRecognitionError(code), code);
      };
      rec.onresult = (ev) => {
        const startIdx = ev.resultIndex ?? 0;
        let combined = "";
        let isFinal = false;
        let confidence = 0;
        let count = 0;
        for (let i = startIdx; i < ev.results.length; i++) {
          const res = ev.results[i];
          const alt = res?.[0];
          if (!alt) continue;
          combined += alt.transcript;
          if (res.isFinal) isFinal = true;
          if (typeof alt.confidence === "number" && Number.isFinite(alt.confidence)) {
            confidence += alt.confidence;
            count++;
          }
        }
        opts.onTranscript({
          transcript: combined.trim(),
          confidence: count > 0 ? confidence / count : 0,
          isFinal,
        });
      };

      rec.start();
      setState("listening");
      return true;
    } catch {
      setState("error");
      opts.onError(mapSpeechRecognitionError("unknown"), "unknown");
      return false;
    }
  }

  function stop() {
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        // Ignore stop errors when already ended
      }
      recognition = null;
    }
    if (state === "listening") setState("idle");
  }

  function setLang(nextLang: VoiceLang) {
    lang = nextLang;
  }

  return {
    start,
    stop,
    setLang,
    getState: () => state,
  };
}

/**
 * Only allows auto-sending a voice transcript when the user explicitly opted in,
 * the confidence meets the threshold, the transcript is non-empty, contains NO
 * dietary/allergen/budget/ETA constraints, and is NOT an order confirmation.
 */
export function shouldAutoSendVoiceTranscript(params: {
  transcript: string;
  confidence: number;
  autoSendEnabled: boolean;
  hasNewConstraints: boolean;
  looksLikeConfirmation: boolean;
}): boolean {
  if (!params.autoSendEnabled) return false;
  if (!params.transcript.trim()) return false;
  if (!Number.isFinite(params.confidence) || params.confidence < MIN_VOICE_CONFIDENCE) {
    return false;
  }
  if (params.hasNewConstraints) return false;
  if (params.looksLikeConfirmation) return false;
  return true;
}

// ---------- Stage 2: Voice output ----------

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadVoiceOutputEnabled(
  storage: StorageLike | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(VOICE_OUTPUT_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveVoiceOutputEnabled(
  enabled: boolean,
  storage: StorageLike | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined
): void {
  if (!storage) return;
  try {
    storage.setItem(VOICE_OUTPUT_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Converts assistant text into a short, speakable summary:
 * - Removes fenced code blocks, raw JSON objects, tool-trace markers, HTML tags, URLs, and markdown
 * - Speaks prices (₹ / Rs.) as "rupees"
 * - Keeps concise sentences only (full text remains visible on screen)
 */
export function toSpeakableSummary(raw: string, maxChars = 360): string {
  let text = raw
    // Drop fenced code blocks (often JSON or tool traces)
    .replace(/```[\s\S]*?```/g, " ")
    // Drop raw JSON-like objects
    .replace(/\{[^{}]{12,}\}/g, " ")
    // Drop tool trace annotations
    .replace(/\b(?:tool-[a-z_]+|output-available|structuredContent)\b[^\n]*/gi, " ")
    // Drop markdown images and unwrap links
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    // Drop URLs
    .replace(/https?:\/\/\S+/gi, " ")
    // Drop HTML tags
    .replace(/<\/?[a-zA-Z][^>]*>/g, " ")
    // Convert rupee symbols/abbreviations to spoken words
    .replace(/₹\s*(\d[\d,]*(?:\.\d{1,2})?)/g, "$1 rupees")
    .replace(/\b(?:Rs\.?|INR)\s*(\d[\d,]*(?:\.\d{1,2})?)/gi, "$1 rupees")
    // Strip markdown bullets / emphasis
    .replace(/[*_`#>~|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!text) return "";
  if (text.length <= maxChars) return text;

  const sentences = text.split(/(?<=[.!?।])\s+/);
  let out = "";
  for (const s of sentences) {
    if (!out) {
      out = s.slice(0, maxChars).trim();
    } else if (out.length + 1 + s.length <= maxChars) {
      out += ` ${s}`;
    } else {
      break;
    }
  }
  return out.trim();
}

export function splitCompletedSentences(buffer: string): {
  sentences: string[];
  remainder: string;
} {
  const sentences: string[] = [];
  let rest = buffer;
  const re = /([\s\S]*?[.!?।])(?:\s+|$)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(buffer)) !== null) {
    const s = match[1]?.trim();
    if (s) sentences.push(s);
    lastIndex = re.lastIndex;
  }
  rest = buffer.slice(lastIndex);
  return { sentences, remainder: rest };
}

export interface SpeechSynthesisLike {
  speak(utterance: { text: string; lang?: string; rate?: number }): void;
  cancel(): void;
}

export function createSpeechOutputController(
  synthInput?: SpeechSynthesisLike | null,
  initialEnabled = false
) {
  const synth: SpeechSynthesisLike | null =
    synthInput !== undefined
      ? synthInput
      : typeof window !== "undefined" && "speechSynthesis" in window
        ? (window.speechSynthesis as unknown as SpeechSynthesisLike)
        : null;
  let enabled = initialEnabled;
  let streamBuffer = "";
  let spokenPrefixLen = 0;
  let defaultLang: VoiceLang = "en-IN";

  function speakText(text: string, lang = defaultLang) {
    if (!enabled || !synth) return;
    const summary = toSpeakableSummary(text);
    if (!summary) return;
    const UtteranceCtor =
      typeof SpeechSynthesisUtterance !== "undefined" ? SpeechSynthesisUtterance : null;
    if (UtteranceCtor) {
      const utt = new UtteranceCtor(summary);
      utt.lang = lang;
      utt.rate = 1.0;
      synth.speak(utt);
    } else {
      synth.speak({ text: summary, lang, rate: 1.0 });
    }
  }

  function pushFullStreamingText(fullText: string, lang = defaultLang) {
    if (!enabled) return;
    if (fullText.length < spokenPrefixLen) {
      // New message started
      spokenPrefixLen = 0;
      streamBuffer = "";
    }
    const delta = fullText.slice(spokenPrefixLen);
    if (!delta) return;
    spokenPrefixLen = fullText.length;
    streamBuffer += delta;
    const { sentences, remainder } = splitCompletedSentences(streamBuffer);
    streamBuffer = remainder;
    for (const s of sentences) {
      speakText(s, lang);
    }
  }

  function flushStreamingText(lang = defaultLang) {
    if (!enabled) return;
    const rem = streamBuffer.trim();
    streamBuffer = "";
    if (rem) speakText(rem, lang);
  }

  function stop() {
    streamBuffer = "";
    if (synth) synth.cancel();
  }

  function resetStream() {
    streamBuffer = "";
    spokenPrefixLen = 0;
  }

  return {
    speakText,
    pushFullStreamingText,
    flushStreamingText,
    stop,
    resetStream,
    setEnabled(next: boolean) {
      enabled = next;
      if (!next) stop();
    },
    setLang(next: VoiceLang) {
      defaultLang = next;
    },
    isEnabled: () => enabled,
  };
}

// ---------- Stage 3: Spoken safety loop ----------

export function evaluateVoiceConfidence(
  confidence: number | undefined,
  transcript: string
): { ok: boolean; reason?: string } {
  if (!transcript.trim()) {
    return { ok: false, reason: "Empty voice transcript." };
  }
  if (typeof confidence !== "number" || !Number.isFinite(confidence)) {
    return { ok: false, reason: "Missing voice recognition confidence." };
  }
  if (confidence < MIN_VOICE_CONFIDENCE) {
    return {
      ok: false,
      reason: `Low voice recognition confidence (${confidence.toFixed(2)} < ${MIN_VOICE_CONFIDENCE}).`,
    };
  }
  return { ok: true };
}

export function buildConstraintReadback(constraints: {
  diet?: Diet;
  excludedAllergens?: string[];
  maxTotalRupees?: number;
  maxEtaMinutes?: number;
}): string {
  const parts: string[] = [];
  if (constraints.diet) parts.push(`diet ${constraints.diet}`);
  if (constraints.excludedAllergens && constraints.excludedAllergens.length > 0) {
    parts.push(`no ${constraints.excludedAllergens.join(", ")}`);
  }
  if (typeof constraints.maxTotalRupees === "number") {
    parts.push(`budget ${constraints.maxTotalRupees} rupees`);
  }
  if (typeof constraints.maxEtaMinutes === "number") {
    parts.push(`under ${constraints.maxEtaMinutes} minutes`);
  }
  if (parts.length === 0) return "";
  return `Got it. Using ${parts.join(", ")}.`;
}

export function buildPreviewReadback(preview: {
  restaurantName: string;
  items: Array<{ dishName: string; quantity: number }>;
  totalPaise: number;
  etaMinutes?: number;
  requiresReconfirmation?: boolean;
}): string {
  const itemText = preview.items
    .map((i) => `${i.quantity} ${i.dishName}`)
    .join(", ");
  const totalRupees = (preview.totalPaise / 100).toFixed(2).replace(/\.00$/, "");
  const etaPart =
    typeof preview.etaMinutes === "number"
      ? ` Estimated delivery ${preview.etaMinutes} minutes.`
      : "";
  const confirmPrompt = preview.requiresReconfirmation
    ? " This total is above 2000 rupees, so please click the Confirm button on screen to place the order."
    : " Should I place this order?";
  return `Order preview from ${preview.restaurantName}: ${itemText}. Total ${totalRupees} rupees.${etaPart}${confirmPrompt}`;
}
