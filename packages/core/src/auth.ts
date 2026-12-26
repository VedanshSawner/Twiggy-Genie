import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  CITIES,
  CITY_DEFAULT_COORDS,
  DIET_VALUES,
  type City,
  type Diet,
} from "./constants.js";
import type { AppDb } from "./db/index.js";
import { apiTokens, profiles, users } from "./db/schema.js";
import { DomainError } from "./errors.js";
import { normalizeAllergens, normalizeDiet } from "./safety.js";

const BCRYPT_ROUNDS = 10;

export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function generateRawToken(): string {
  return `tg_${crypto.randomBytes(24).toString("hex")}`;
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function getSessionSecret(): string {
  return process.env.SESSION_SECRET || "dev-twiggy-genie-session-secret-change-me";
}

export function signSessionCookie(userId: string): string {
  const issuedAt = Date.now().toString(36);
  const payload = `${userId}.${issuedAt}`;
  const sig = crypto
    .createHmac("sha256", getSessionSecret())
    .update(payload)
    .digest("hex");
  return `${payload}.${sig}`;
}

export function verifySessionCookie(cookieValue: string | undefined): string | null {
  if (!cookieValue) return null;
  const parts = cookieValue.split(".");
  if (parts.length !== 3) return null;
  const [userId, issuedAt, sig] = parts;
  if (!userId || !issuedAt || !sig) return null;
  const payload = `${userId}.${issuedAt}`;
  const expected = crypto
    .createHmac("sha256", getSessionSecret())
    .update(payload)
    .digest("hex");
  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  return userId;
}

const BirthDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Birth date must be YYYY-MM-DD");

export const SignupInputSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(100),
  city: z.enum(CITIES).default("Bengaluru"),
  diet: z.enum(DIET_VALUES).default("veg"),
  allergens: z.array(z.string()).default([]),
  defaultBudgetRupees: z.number().int().positive().max(100000).optional(),
  birthDate: BirthDateSchema.optional(),
  addressLabel: z.string().trim().min(1).max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

export type SignupInput = z.infer<typeof SignupInputSchema>;

export const LoginInputSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1),
});

export const EvalTokenInputSchema = z.object({
  diet: z.enum(DIET_VALUES),
  allergens: z.array(z.string()).default([]),
  city: z.enum(CITIES),
  budget: z.number().int().positive().max(100000).optional().default(500),
});

export const UpdateProfileInputSchema = z.object({
  diet: z.enum(DIET_VALUES).optional(),
  allergens: z.array(z.string()).optional(),
  defaultBudgetRupees: z.number().int().positive().max(100000).nullable().optional(),
  birthDate: BirthDateSchema.nullable().optional(),
  city: z.enum(CITIES).optional(),
  addressLabel: z.string().trim().min(1).max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

export interface UserProfileDTO {
  userId: string;
  email: string | null;
  name: string;
  diet: Diet;
  allergens: string[];
  defaultBudgetPaise: number | null;
  birthDate: string | null;
  totalDelayedMinutes: number;
  consecutiveDelayedOrders: number;
  lastBirthdayPerkYear: number | null;
  city: City;
  addressLabel: string;
  lat: number;
  lng: number;
}

export async function createApiTokenForUser(
  db: AppDb,
  userId: string,
  label = "default"
): Promise<string> {
  const rawToken = generateRawToken();
  const tokenHash = hashToken(rawToken);
  await db.insert(apiTokens).values({
    id: generateId("tok"),
    userId,
    tokenHash,
    label,
  });
  return rawToken;
}

export async function authenticateBearerToken(
  db: AppDb,
  rawToken: string
): Promise<UserProfileDTO | null> {
  if (!rawToken || rawToken.length < 10) return null;
  const tokenHash = hashToken(rawToken);
  const rows = await db
    .select({
      userId: apiTokens.userId,
      expiresAt: apiTokens.expiresAt,
      revokedAt: apiTokens.revokedAt,
    })
    .from(apiTokens)
    .where(and(eq(apiTokens.tokenHash, tokenHash), isNull(apiTokens.revokedAt)))
    .limit(1);

  const tokenRow = rows[0];
  if (!tokenRow) return null;
  if (tokenRow.expiresAt && tokenRow.expiresAt.getTime() <= Date.now()) {
    return null;
  }
  return getProfile(db, tokenRow.userId);
}

export async function getProfile(db: AppDb, userId: string): Promise<UserProfileDTO> {
  const rows = await db
    .select({
      userId: users.id,
      email: users.email,
      name: users.name,
      diet: profiles.diet,
      allergens: profiles.allergens,
      defaultBudgetPaise: profiles.defaultBudgetPaise,
      birthDate: profiles.birthDate,
      totalDelayedMinutes: profiles.totalDelayedMinutes,
      consecutiveDelayedOrders: profiles.consecutiveDelayedOrders,
      lastBirthdayPerkYear: profiles.lastBirthdayPerkYear,
      city: profiles.city,
      addressLabel: profiles.addressLabel,
      lat: profiles.lat,
      lng: profiles.lng,
    })
    .from(users)
    .innerJoin(profiles, eq(profiles.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new DomainError("NOT_FOUND", "User profile not found.", 404);
  }
  return {
    userId: row.userId,
    email: row.email,
    name: row.name,
    diet: (normalizeDiet(row.diet) ?? "veg") as Diet,
    allergens: normalizeAllergens(row.allergens),
    defaultBudgetPaise: row.defaultBudgetPaise,
    birthDate: row.birthDate ?? null,
    totalDelayedMinutes: row.totalDelayedMinutes ?? 0,
    consecutiveDelayedOrders: row.consecutiveDelayedOrders ?? 0,
    lastBirthdayPerkYear: row.lastBirthdayPerkYear ?? null,
    city: row.city as City,
    addressLabel: row.addressLabel,
    lat: row.lat,
    lng: row.lng,
  };
}

export async function signupUser(
  db: AppDb,
  rawInput: unknown
): Promise<{ user: UserProfileDTO; token: string }> {
  const parsed = SignupInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid signup input", 400);
  }
  const input = parsed.data;

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, input.email))
    .limit(1);

  if (existing[0]) {
    throw new DomainError("CONFLICT", "An account with this email already exists.", 409);
  }

  const userId = generateId("usr");
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
  const cityDefaults = CITY_DEFAULT_COORDS[input.city];

  await db.insert(users).values({
    id: userId,
    email: input.email,
    passwordHash,
    name: input.name,
    isEval: false,
  });

  await db.insert(profiles).values({
    userId,
    diet: input.diet,
    allergens: normalizeAllergens(input.allergens),
    defaultBudgetPaise: input.defaultBudgetRupees ? input.defaultBudgetRupees * 100 : null,
    birthDate: input.birthDate ?? null,
    city: input.city,
    addressLabel: input.addressLabel ?? cityDefaults.address,
    lat: input.lat ?? cityDefaults.lat,
    lng: input.lng ?? cityDefaults.lng,
  });

  const token = await createApiTokenForUser(db, userId, "web-session");
  const user = await getProfile(db, userId);
  return { user, token };
}

export async function loginUser(
  db: AppDb,
  rawInput: unknown
): Promise<{ user: UserProfileDTO; token: string }> {
  const parsed = LoginInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("VALIDATION_ERROR", "Invalid email or password format.", 400);
  }
  const input = parsed.data;

  const rows = await db
    .select({ id: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.email, input.email))
    .limit(1);

  const row = rows[0];
  if (!row || !row.passwordHash) {
    throw new DomainError("UNAUTHORIZED", "Invalid email or password.", 401);
  }

  const valid = await bcrypt.compare(input.password, row.passwordHash);
  if (!valid) {
    throw new DomainError("UNAUTHORIZED", "Invalid email or password.", 401);
  }

  const token = await createApiTokenForUser(db, row.id, "web-login");
  const user = await getProfile(db, row.id);
  return { user, token };
}

export async function updateProfile(
  db: AppDb,
  userId: string,
  rawPatch: unknown
): Promise<UserProfileDTO> {
  const parsed = UpdateProfileInputSchema.safeParse(rawPatch);
  if (!parsed.success) {
    throw new DomainError("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid profile update.", 400);
  }
  const patch = parsed.data;
  const current = await getProfile(db, userId);

  if (
    current.birthDate !== null &&
    patch.birthDate !== undefined &&
    patch.birthDate !== current.birthDate
  ) {
    throw new DomainError(
      "FORBIDDEN",
      "Birth date cannot be changed once set.",
      403
    );
  }

  const nextCity = patch.city ?? current.city;
  const cityDefaults = CITY_DEFAULT_COORDS[nextCity];
  const cityChanged = patch.city !== undefined && patch.city !== current.city;

  await db
    .update(profiles)
    .set({
      diet: patch.diet ?? current.diet,
      allergens:
        patch.allergens !== undefined
          ? normalizeAllergens(patch.allergens)
          : current.allergens,
      defaultBudgetPaise:
        patch.defaultBudgetRupees !== undefined
          ? patch.defaultBudgetRupees === null
            ? null
            : patch.defaultBudgetRupees * 100
          : current.defaultBudgetPaise,
      birthDate: patch.birthDate !== undefined ? patch.birthDate : current.birthDate,
      city: nextCity,
      addressLabel:
        patch.addressLabel ?? (cityChanged ? cityDefaults.address : current.addressLabel),
      lat: patch.lat ?? (cityChanged ? cityDefaults.lat : current.lat),
      lng: patch.lng ?? (cityChanged ? cityDefaults.lng : current.lng),
      updatedAt: new Date(),
    })
    .where(eq(profiles.userId, userId));

  return getProfile(db, userId);
}

/**
 * Required test contract: POST /api/eval/token
 * Creates a fresh user with the given profile and returns a bearer token.
 */
export async function createEvalUserAndToken(
  db: AppDb,
  rawInput: unknown
): Promise<{ token: string; userId: string }> {
  const parsed = EvalTokenInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid eval token payload.",
      400
    );
  }
  const input = parsed.data;
  const userId = generateId("eval");
  const cityDefaults = CITY_DEFAULT_COORDS[input.city];

  await db.insert(users).values({
    id: userId,
    email: null,
    passwordHash: null,
    name: `Eval User (${input.city})`,
    isEval: true,
  });

  await db.insert(profiles).values({
    userId,
    diet: input.diet,
    allergens: normalizeAllergens(input.allergens),
    defaultBudgetPaise: input.budget * 100,
    city: input.city,
    addressLabel: cityDefaults.address,
    lat: cityDefaults.lat,
    lng: cityDefaults.lng,
  });

  const token = await createApiTokenForUser(db, userId, "eval");
  return { token, userId };
}
