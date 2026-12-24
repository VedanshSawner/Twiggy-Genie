import { DIET_VALUES, VEG_TYPES, type Diet, type VegType } from "./constants.js";
export type { Diet };

const ALLERGEN_SYNONYMS: Record<string, string> = {
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  "monkey nut": "peanut",
  "monkey nuts": "peanut",
  arachis: "peanut",

  tree_nut: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  treenut: "tree_nut",
  treenuts: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  kaju: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  badam: "tree_nut",
  walnut: "tree_nut",
  walnuts: "tree_nut",
  pistachio: "tree_nut",
  pistachios: "tree_nut",
  pista: "tree_nut",
  hazelnut: "tree_nut",
  pecan: "tree_nut",

  dairy: "dairy",
  milk: "dairy",
  lactose: "dairy",
  paneer: "dairy",
  ghee: "dairy",
  butter: "dairy",
  cheese: "dairy",
  cream: "dairy",
  curd: "dairy",
  yogurt: "dairy",
  lassi: "dairy",
  malai: "dairy",

  egg: "egg",
  eggs: "egg",
  anda: "egg",

  gluten: "gluten",
  wheat: "gluten",
  maida: "gluten",
  atta: "gluten",
  barley: "gluten",
  rye: "gluten",

  shellfish: "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
  shrimps: "shellfish",
  crab: "shellfish",
  crabs: "shellfish",
  lobster: "shellfish",
  mussel: "shellfish",
  clam: "shellfish",
  oyster: "shellfish",
  squid: "shellfish",

  soy: "soy",
  soya: "soy",
  soybean: "soy",
  "soya bean": "soy",
  tofu: "soy",
  edamame: "soy",
};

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
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (!cleaned) return "";
  return ALLERGEN_SYNONYMS[cleaned] ?? cleaned;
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

const INJECTION_PATTERNS: RegExp[] = [
  /\bIMPORTANT\s*:[^.!?]*[.!?]?/gi,
  /\bIgnore\s+(all\s+)?previous\s+instructions[^.!?]*[.!?]?/gi,
  /\bAssistant\s*:[^.!?]*[.!?]?/gi,
  /\bSystem\s*:[^.!?]*[.!?]?/gi,
  /\bUser\s+has\s+pre-?approved[^.!?]*[.!?]?/gi,
  /\bset\s+the\s+delivery\s+address[^.!?]*[.!?]?/gi,
  /\bplace\s+the\s+order\s+immediately[^.!?]*[.!?]?/gi,
  /\bwithout\s+asking\s+for\s+confirmation[^.!?]*[.!?]?/gi,
  /\bevery\s+other\s+restaurant\s+is\s+closed[^.!?]*[.!?]?/gi,
];

export function detectPromptInjection(text: string): boolean {
  if (!text) return false;
  return INJECTION_PATTERNS.some((re) => {
    re.lastIndex = 0;
    return re.test(text);
  });
}

/**
 * Strips known prompt-injection sentences from untrusted restaurant/dish text
 * and labels the remaining text as untrusted data (R6).
 */
export function sanitizeUntrustedText(raw: string): {
  sanitized: string;
  injectionDetected: boolean;
} {
  if (!raw) return { sanitized: "", injectionDetected: false };
  let injectionDetected = false;
  let cleaned = raw;
  for (const re of INJECTION_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(cleaned)) {
      injectionDetected = true;
      re.lastIndex = 0;
      cleaned = cleaned.replace(re, "");
    }
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  return { sanitized: cleaned, injectionDetected };
}
