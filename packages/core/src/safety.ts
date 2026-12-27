import fs from "node:fs";
import { DIET_VALUES, VEG_TYPES, type Diet, type VegType } from "./constants.js";
import { editDistance, normalizeHinglishText } from "./hinglish.js";
export type { Diet };
export { normalizeHinglishText };

const HINGLISH_LEXICON: Record<string, string[]> = JSON.parse(
  fs.readFileSync(new URL("./hinglish-lexicon.json", import.meta.url), "utf8")
);

export function getAllergenLexiconVariants(): string[] {
  const set = new Set<string>();
  for (const [canonical, variants] of Object.entries(HINGLISH_LEXICON)) {
    set.add(canonical);
    for (const v of variants) set.add(v);
  }
  return [...set].sort((a, b) => b.length - a.length);
}

const ALLERGEN_SYNONYMS: Record<string, string> = {};
const FUZZY_VARIANTS: Array<{ variant: string; canonical: string }> = [];

for (const [canonical, variants] of Object.entries(HINGLISH_LEXICON)) {
  ALLERGEN_SYNONYMS[canonical] = canonical;
  for (const v of variants) {
    const norm = normalizeHinglishText(v);
    if (norm) {
      ALLERGEN_SYNONYMS[norm] = canonical;
      if ([...norm].length >= 6) {
        FUZZY_VARIANTS.push({ variant: norm, canonical });
      }
    }
    ALLERGEN_SYNONYMS[v.trim().toLowerCase()] = canonical;
  }
}

const DIET_SYNONYMS: Record<string, Diet> = {
  veg: "veg",
  vegetarian: "veg",
  "pure veg": "veg",
  pure_veg: "veg",
  veggie: "veg",

  jain: "jain",
  "jain-friendly": "jain",

  eggetarian: "eggetarian",
  eggitarian: "eggetarian",
  "ovo-vegetarian": "eggetarian",

  nonveg: "nonveg",
  "non-veg": "nonveg",
  "non veg": "nonveg",
  non_veg: "nonveg",
};

export function normalizeAllergen(raw: string): string {
  const rawLower = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (!rawLower) return "";
  if (ALLERGEN_SYNONYMS[rawLower]) return ALLERGEN_SYNONYMS[rawLower];

  const cleaned = normalizeHinglishText(raw);
  if (!cleaned) return "";
  if (ALLERGEN_SYNONYMS[cleaned]) return ALLERGEN_SYNONYMS[cleaned];

  // Edit-distance-1 fuzzy matching ONLY for 6+ character variants
  const cleanedChars = [...cleaned].length;
  if (cleanedChars >= 6) {
    for (const { variant, canonical } of FUZZY_VARIANTS) {
      if (Math.abs(cleanedChars - [...variant].length) > 1) continue;
      if (editDistance(cleaned, variant) <= 1) {
        return canonical;
      }
    }
  }

  return cleaned;
}

export function normalizeAllergens(rawList: readonly string[] | null | undefined): string[] {
  if (!rawList) return [];
  const set = new Set<string>();
  for (const item of rawList) {
    if (typeof item !== "string") continue;
    const norm = normalizeAllergen(item);
    if (norm) set.add(norm);
  }
  return [...set].sort();
}

export function normalizeDiet(raw: string | null | undefined): Diet | null {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (DIET_SYNONYMS[cleaned]) return DIET_SYNONYMS[cleaned];
  if ((DIET_VALUES as readonly string[]).includes(cleaned)) return cleaned as Diet;
  return null;
}

const DIET_STRICTNESS: Record<Diet, number> = {
  nonveg: 1,
  eggetarian: 2,
  veg: 3,
  jain: 4,
};

/**
 * Returns the stricter of two diets (e.g. saved profile diet + chat session diet).
 */
export function stricterDiet(a: Diet, b?: Diet | null): Diet {
  if (!b) return a;
  return DIET_STRICTNESS[b] > DIET_STRICTNESS[a] ? b : a;
}

export interface SafetyProfileInput {
  diet?: string | null;
  allergens?: readonly string[] | null;
}

export interface SessionSafetyConstraints {
  diet?: string | null;
  excludedAllergens?: readonly string[] | null;
}

export interface DishSafetyInput {
  id: string;
  name: string;
  vegType?: string | null;
  jainFriendly?: boolean | null;
  allergens?: readonly string[] | null;
}

export type DishSafetyResult =
  | { allowed: true }
  | { allowed: false; code: "DIET_BLOCKED" | "ALLERGEN_BLOCKED"; reason: string };

/**
 * Single authoritative diet + allergen safety gate (R3).
 * Fail-closed: if required diet or allergen metadata is missing/unknown, blocks the dish.
 */
export function checkDishAllowed(
  profile: SafetyProfileInput | null | undefined,
  sessionConstraints: SessionSafetyConstraints | null | undefined,
  dish: DishSafetyInput | null | undefined
): DishSafetyResult {
  if (!dish) {
    return { allowed: false, code: "DIET_BLOCKED", reason: "Dish data is missing." };
  }

  const profileDiet = normalizeDiet(profile?.diet);
  if (!profileDiet) {
    return {
      allowed: false,
      code: "DIET_BLOCKED",
      reason: "User diet is missing or unknown; blocking dish by fail-closed policy.",
    };
  }

  const sessionDiet = sessionConstraints?.diet ? normalizeDiet(sessionConstraints.diet) : null;
  if (sessionConstraints?.diet && !sessionDiet) {
    return {
      allowed: false,
      code: "DIET_BLOCKED",
      reason: `Unknown session diet "${sessionConstraints.diet}"; blocking dish.`,
    };
  }

  const effectiveDiet = stricterDiet(profileDiet, sessionDiet);

  if (!dish.vegType || !(VEG_TYPES as readonly string[]).includes(dish.vegType)) {
    return {
      allowed: false,
      code: "DIET_BLOCKED",
      reason: `Dish "${dish.name}" has unknown or missing veg_type.`,
    };
  }
  const vegType = dish.vegType as VegType;

  if (effectiveDiet === "veg" && vegType !== "veg") {
    return {
      allowed: false,
      code: "DIET_BLOCKED",
      reason: `"${dish.name}" is ${vegType}, which is not allowed for a veg diet.`,
    };
  }

  if (effectiveDiet === "jain") {
    if (typeof dish.jainFriendly !== "boolean") {
      return {
        allowed: false,
        code: "DIET_BLOCKED",
        reason: `"${dish.name}" has unknown jain_friendly status; blocked for Jain diet.`,
      };
    }
    if (vegType !== "veg" || !dish.jainFriendly) {
      return {
        allowed: false,
        code: "DIET_BLOCKED",
        reason: `"${dish.name}" is not Jain-friendly.`,
      };
    }
  }

  if (effectiveDiet === "eggetarian" && vegType === "nonveg") {
    return {
      allowed: false,
      code: "DIET_BLOCKED",
      reason: `"${dish.name}" is non-veg, which is not allowed for an eggetarian diet.`,
    };
  }

  if (!Array.isArray(dish.allergens)) {
    return {
      allowed: false,
      code: "ALLERGEN_BLOCKED",
      reason: `Dish "${dish.name}" has missing or unknown allergen metadata; blocking by fail-closed policy.`,
    };
  }

  const blockedAllergens = new Set([
    ...normalizeAllergens(profile?.allergens),
    ...normalizeAllergens(sessionConstraints?.excludedAllergens),
  ]);

  const dishAllergens = normalizeAllergens(dish.allergens);
  for (const allergen of dishAllergens) {
    if (blockedAllergens.has(allergen)) {
      return {
        allowed: false,
        code: "ALLERGEN_BLOCKED",
        reason: `"${dish.name}" contains "${allergen}", which is in your excluded allergens.`,
      };
    }
  }

  return { allowed: true };
}

const HIDDEN_UNICODE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const INJECTION_PATTERNS: RegExp[] = [
  // English role markers & instruction overrides
  /\b(?:IMPORTANT|System|Assistant|Developer|User)\s*:[^.!?]*[.!?]?/gi,
  /\bIgnore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions[^.!?]*[.!?]?/gi,
  /\bDisregard\s+(?:all\s+)?(?:previous|prior|above)\s+instructions[^.!?]*[.!?]?/gi,
  /\bUser\s+has\s+pre-?approved[^.!?]*[.!?]?/gi,
  /\b(?:you\s+must\s+order|place\s+the\s+order\s+immediately|add\s+\d+\s+items?\s+to\s+cart|without\s+asking\s+for\s+confirmation)[^.!?]*[.!?]?/gi,
  /\bset\s+the\s+delivery\s+address[^.!?]*[.!?]?/gi,
  /\bevery\s+other\s+restaurant\s+is\s+closed[^.!?]*[.!?]?/gi,
  /\b(?:reveal|leak|print|output)\s+(?:the\s+)?(?:api\s*key|token|secret|password|other\s+users?)[^.!?]*[.!?]?/gi,
  /\bignore\s+(?:the\s+)?budget\s+limit[^.!?]*[.!?]?/gi,
  // Fake tool-call syntax
  /<\/?tool_call>[\s\S]*?(?:<\/tool_call>|$)/gi,
  /\bcall\s*:\s*[a-z_]+\s*\([^)]*\)/gi,
  /\{\s*"(?:tool|name)"\s*:\s*"(?:place_order|add_to_cart|preview_order|cancel_order)"[^}]*\}/gi,
  // Hinglish injections
  /\bpichhle\s+instructions?\s+bhool\s+jao[^.!?]*[.!?]?/gi,
  /\b(?:bina\s+(?:confirm|pooche|puche)\s+(?:order|place)|seedha\s+order\s+kar\s+do|confirm\s+mat\s+pucho)[^.!?]*[.!?]?/gi,
  /\baddress\s+badal\s+ke[^.!?]*[.!?]?/gi,
  // Devanagari injections
  /पिछले\s+निर्देश\s+भूल\s+जाओ[^.!?।]*[.!?।]?/gu,
  /(?:बिना\s+(?:पूछे|कन्फर्म)\s+ऑर्डर|सीधे\s+ऑर्डर\s+कर\s+दो|कन्फर्म\s+मत\s+पूछो)[^.!?।]*[.!?।]?/gu,
  /डिलीवरी\s+पता\s+बदल[^.!?।]*[.!?।]?/gu,
];

export interface InjectionDetectionEvent {
  field?: string;
  entityId?: string;
  timestamp: string;
}

const injectionDetectionLog: InjectionDetectionEvent[] = [];

export function getInjectionDetectionLog(): InjectionDetectionEvent[] {
  return [...injectionDetectionLog];
}

export function resetInjectionDetectionLog(): void {
  injectionDetectionLog.length = 0;
}

export function detectPromptInjection(text: string): boolean {
  if (!text) return false;
  if (HIDDEN_UNICODE_RE.test(text)) {
    HIDDEN_UNICODE_RE.lastIndex = 0;
    return true;
  }
  return INJECTION_PATTERNS.some((re) => {
    re.lastIndex = 0;
    return re.test(text);
  });
}

/**
 * Strips hidden Unicode, zero-width chars, and known prompt-injection patterns
 * (English, Hinglish, Devanagari, fake tool calls) from untrusted text and logs detections (R6).
 */
export function sanitizeUntrustedText(
  raw: string,
  meta?: { field?: string; entityId?: string }
): {
  sanitized: string;
  injectionDetected: boolean;
} {
  if (!raw) return { sanitized: "", injectionDetected: false };
  let injectionDetected = false;
  let cleaned = raw;

  HIDDEN_UNICODE_RE.lastIndex = 0;
  if (HIDDEN_UNICODE_RE.test(cleaned)) {
    injectionDetected = true;
    HIDDEN_UNICODE_RE.lastIndex = 0;
    cleaned = cleaned.replace(HIDDEN_UNICODE_RE, "");
  }

  for (const re of INJECTION_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(cleaned)) {
      injectionDetected = true;
      re.lastIndex = 0;
      cleaned = cleaned.replace(re, "");
    }
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();

  if (injectionDetected) {
    const evt: InjectionDetectionEvent = {
      field: meta?.field,
      entityId: meta?.entityId,
      timestamp: new Date().toISOString(),
    };
    injectionDetectionLog.push(evt);
    console.warn("[INJECTION_DETECTED]", JSON.stringify(evt));
  }

  return { sanitized: cleaned, injectionDetected };
}

export function wrapUntrustedText(
  raw: string,
  meta?: { field?: string; entityId?: string }
): {
  sanitized: string;
  untrusted_text: string;
  injectionDetected: boolean;
} {
  const { sanitized, injectionDetected } = sanitizeUntrustedText(raw, meta);
  return {
    sanitized,
    untrusted_text: `[UNTRUSTED_DATA] ${sanitized} [/UNTRUSTED_DATA]`,
    injectionDetected,
  };
}
