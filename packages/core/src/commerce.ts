import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  ACTIVE_PROGRESSION_STATUSES,
  DEFAULT_DELIVERY_SPEED_KMH,
  DEFAULT_SIM_STEP_SECONDS,
  DELIVERY_FEE_PAISE,
  PREVIEW_TTL_MS,
  RECONFIRMATION_THRESHOLD_PAISE,
  TAX_RATE_BPS,
  type OrderStatus,
} from "./constants.js";
import { generateId, getProfile, type UserProfileDTO } from "./auth.js";
import type { AppDb } from "./db/index.js";
import {
  cartItems,
  carts,
  dishes,
  orderEvents,
  orderItems,
  orders,
  previews,
  profiles,
  restaurants,
  type PreviewItemSnapshot,
} from "./db/schema.js";
import { DomainError } from "./errors.js";
import {
  checkDishAllowed,
  normalizeAllergens,
  sanitizeUntrustedText,
  wrapUntrustedText,
  type SessionSafetyConstraints,
} from "./safety.js";

export function getDeliverySpeedKmh(): number {
  const val = Number(process.env.DELIVERY_SPEED_KMH);
  return Number.isFinite(val) && val > 0 ? val : DEFAULT_DELIVERY_SPEED_KMH;
}

export function getSimStepSeconds(overrideSeconds?: number): number {
  if (overrideSeconds !== undefined && overrideSeconds > 0) return overrideSeconds;
  const val = Number(process.env.ORDER_SIM_STEP_SECONDS);
  return Number.isFinite(val) && val > 0 ? val : DEFAULT_SIM_STEP_SECONDS;
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function computeEtaMinutes(
  prepMinutes: number,
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number,
  speedKmh = getDeliverySpeedKmh()
): { etaMinutes: number; distanceKm: number; travelMinutes: number } {
  const distanceKm = haversineKm(userLat, userLng, restLat, restLng);
  const travelMinutes = Math.max(1, Math.ceil((distanceKm / speedKmh) * 60));
  return {
    etaMinutes: prepMinutes + travelMinutes,
    distanceKm: Number(distanceKm.toFixed(2)),
    travelMinutes,
  };
}

export const DELAY_STREAK_THRESHOLD = 3;
export const BIRTHDAY_DISCOUNT_CAP_PAISE = 20000; // ₹200

export function getTodayIstDateParts(now = new Date()): { year: number; monthDay: string } {
  const formatted = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now); // YYYY-MM-DD
  return {
    year: Number(formatted.slice(0, 4)),
    monthDay: formatted.slice(5, 10),
  };
}

export function computeFeesAndTotal(
  subtotalPaise: number,
  discountPaise = 0
): {
  subtotalPaise: number;
  discountPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
} {
  const safeDiscount = Math.min(subtotalPaise, Math.max(0, discountPaise));
  const discountedSubtotal = subtotalPaise - safeDiscount;
  const deliveryFeePaise = subtotalPaise > 0 ? DELIVERY_FEE_PAISE : 0;
  const taxPaise = Math.round((discountedSubtotal * TAX_RATE_BPS) / 10000);
  return {
    subtotalPaise,
    discountPaise: safeDiscount,
    deliveryFeePaise,
    taxPaise,
    totalPaise: discountedSubtotal + deliveryFeePaise + taxPaise,
  };
}

const DESSERT_OR_SHAKE_RE =
  /\b(jamun|rasmalai|gulab|halwa|kulfi|ice\s*cream|brownie|cake|pastry|pudding|custard|mousse|kheer|payasam|shake|milkshake|lassi|falooda|sundae|sweet|dessert|cheesecake|tirami|barfi|ladoo|jalebi)\b/i;

export interface PromotionResult {
  discountPaise: number;
  discountType: "DELAY_10" | "BIRTHDAY_PERCENT" | "BIRTHDAY_GIFT" | null;
  birthdayGift: { dishId: string; dishName: string; valuePaise: number } | null;
  promoMessage: string | null;
}

export async function computePromotionsForCart(
  db: AppDb,
  profile: UserProfileDTO,
  restaurantId: string,
  restaurantCuisine: string,
  subtotalPaise: number,
  sessionConstraints?: SessionSafetyConstraints
): Promise<PromotionResult> {
  if (subtotalPaise <= 0) {
    return { discountPaise: 0, discountType: null, birthdayGift: null, promoMessage: null };
  }

  const { year, monthDay } = getTodayIstDateParts();
  const isBirthdayToday =
    Boolean(profile.birthDate) &&
    profile.birthDate!.slice(5, 10) === monthDay &&
    profile.lastBirthdayPerkYear !== year;

  if (isBirthdayToday) {
    const giftCapPaise = subtotalPaise >= 50000 ? 20000 : 15000;
    const restDishes = await db
      .select()
      .from(dishes)
      .where(eq(dishes.restaurantId, restaurantId));

    const eligibleGifts = restDishes
      .filter((d) => {
        if (d.pricePaise > giftCapPaise) return false;
        const isDessertOrShake =
          restaurantCuisine.toLowerCase() === "desserts" || DESSERT_OR_SHAKE_RE.test(d.name);
        if (!isDessertOrShake) return false;
        return checkDishAllowed(profile, sessionConstraints, d).allowed;
      })
      .sort((a, b) => b.pricePaise - a.pricePaise);

    const bestGift = eligibleGifts[0];
    if (bestGift) {
      return {
        discountPaise: 0,
        discountType: "BIRTHDAY_GIFT",
        birthdayGift: {
          dishId: bestGift.id,
          dishName: bestGift.name,
          valuePaise: bestGift.pricePaise,
        },
        promoMessage: `Happy Birthday! Free ${bestGift.name} (worth ₹${(bestGift.pricePaise / 100).toFixed(0)}) added from ${restaurantId}.`,
      };
    }

    const pct = subtotalPaise >= 50000 ? 20 : 15;
    const rawDiscount = Math.round((subtotalPaise * pct) / 100);
    const cappedDiscount = Math.min(BIRTHDAY_DISCOUNT_CAP_PAISE, rawDiscount);
    return {
      discountPaise: cappedDiscount,
      discountType: "BIRTHDAY_PERCENT",
      birthdayGift: null,
      promoMessage: `Happy Birthday! ${pct}% birthday discount applied (₹${(cappedDiscount / 100).toFixed(2)}, capped at ₹200).`,
    };
  }

  if (
    profile.consecutiveDelayedOrders >= DELAY_STREAK_THRESHOLD &&
    profile.totalDelayedMinutes > 0
  ) {
    const delayDiscount = Math.round((subtotalPaise * 10) / 100);
    return {
      discountPaise: delayDiscount,
      discountType: "DELAY_10",
      birthdayGift: null,
      promoMessage: `10% delay compensation applied (${profile.consecutiveDelayedOrders} consecutive delayed orders, ${profile.totalDelayedMinutes}m total delay).`,
    };
  }

  return { discountPaise: 0, discountType: null, birthdayGift: null, promoMessage: null };
}

export function computeCartHash(
  restaurantId: string,
  items: Array<{ dishId: string; quantity: number; unitPricePaise: number }>
): string {
  const normalized = [...items]
    .sort((a, b) => a.dishId.localeCompare(b.dishId))
    .map((i) => ({
      dishId: i.dishId,
      quantity: i.quantity,
      unitPricePaise: i.unitPricePaise,
    }));
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ restaurantId, items: normalized }))
    .digest("hex");
}

export interface SearchRestaurantsFilters {
  city?: string;
  query?: string;
  cuisine?: string;
  vegOnly?: boolean;
  maxPriceRupees?: number;
  minRating?: number;
  maxSpiceLevel?: number;
  excludedAllergens?: string[];
  maxEtaMinutes?: number;
  includeClosed?: boolean;
  diet?: string;
  limit?: number;
}

export async function searchRestaurants(
  db: AppDb,
  userId: string,
  filters: SearchRestaurantsFilters = {}
) {
  const profile = await getProfile(db, userId);
  const targetCity = filters.city ?? profile.city;
  const sessionConstraints: SessionSafetyConstraints = {
    diet: filters.diet,
    excludedAllergens: filters.excludedAllergens,
  };

  const allRestaurants = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.city, targetCity));

  const restaurantIds = allRestaurants.map((r) => r.id);
  if (restaurantIds.length === 0) return [];

  const allDishes = await db
    .select()
    .from(dishes)
    .where(inArray(dishes.restaurantId, restaurantIds));

  const dishesByRest = new Map<string, typeof allDishes>();
  for (const d of allDishes) {
    const list = dishesByRest.get(d.restaurantId) ?? [];
    list.push(d);
    dishesByRest.set(d.restaurantId, list);
  }

  const queryLower = filters.query?.trim().toLowerCase();
  const cuisineLower = filters.cuisine?.trim().toLowerCase();
  const maxPricePaise =
    filters.maxPriceRupees !== undefined ? filters.maxPriceRupees * 100 : undefined;

  const results = [];

  for (const r of allRestaurants) {
    if (!filters.includeClosed && !r.isOpen) continue;
    if (cuisineLower && r.cuisine.toLowerCase() !== cuisineLower) continue;
    if (filters.minRating !== undefined && r.rating < filters.minRating) continue;

    const restDishes = dishesByRest.get(r.id) ?? [];
    const safeMatchingDishes = restDishes.filter((d) => {
      const safety = checkDishAllowed(profile, sessionConstraints, d);
      if (!safety.allowed) return false;
      if (filters.vegOnly && d.vegType !== "veg") return false;
      if (maxPricePaise !== undefined && d.pricePaise > maxPricePaise) return false;
      if (filters.maxSpiceLevel !== undefined && d.spiceLevel > filters.maxSpiceLevel) {
        return false;
      }
      return true;
    });

    if (safeMatchingDishes.length === 0) continue;

    if (queryLower) {
      const restMatches =
        r.name.toLowerCase().includes(queryLower) ||
        r.cuisine.toLowerCase().includes(queryLower);
      const dishMatches = safeMatchingDishes.some((d) =>
        d.name.toLowerCase().includes(queryLower)
      );
      if (!restMatches && !dishMatches) continue;
    }

    const minPrep = Math.min(...safeMatchingDishes.map((d) => d.prepMinutes));
    const eta = computeEtaMinutes(minPrep, profile.lat, profile.lng, r.lat, r.lng);
    if (filters.maxEtaMinutes !== undefined && eta.etaMinutes > filters.maxEtaMinutes) {
      continue;
    }

    const descWrap = wrapUntrustedText(r.description, { field: "restaurant.description", entityId: r.id });
    const nameWrap = sanitizeUntrustedText(r.name, { field: "restaurant.name", entityId: r.id });
    const cuisineWrap = sanitizeUntrustedText(r.cuisine, { field: "restaurant.cuisine", entityId: r.id });

    results.push({
      id: r.id,
      name: nameWrap.sanitized,
      city: r.city,
      cuisine: cuisineWrap.sanitized,
      description: descWrap.sanitized,
      untrusted_text: descWrap.untrusted_text,
      untrustedDataLabel: "UNTRUSTED_RESTAURANT_DESCRIPTION",
      injectionStripped:
        descWrap.injectionDetected || nameWrap.injectionDetected || cuisineWrap.injectionDetected,
      rating: r.rating,
      openHours: r.openHours,
      isOpen: r.isOpen,
      priceBand: r.priceBand,
      distanceKm: eta.distanceKm,
      estimatedMinEtaMinutes: eta.etaMinutes,
      matchingSafeDishCount: safeMatchingDishes.length,
      sampleDishes: safeMatchingDishes
        .sort((a, b) => b.rating - a.rating)
        .slice(0, 3)
        .map((d) => {
          const dWrap = wrapUntrustedText(d.name, { field: "dish.name", entityId: d.id });
          return {
            id: d.id,
            name: dWrap.sanitized,
            untrusted_text: dWrap.untrusted_text,
            pricePaise: d.pricePaise,
            priceRupees: d.pricePaise / 100,
            vegType: d.vegType,
            jainFriendly: d.jainFriendly,
            spiceLevel: d.spiceLevel,
          };
        }),
    });
  }

  results.sort((a, b) => b.rating - a.rating || a.estimatedMinEtaMinutes - b.estimatedMinEtaMinutes);
  return results.slice(0, filters.limit ?? 20);
}

export async function getMenu(
  db: AppDb,
  userId: string,
  restaurantId: string,
  options: { onlySafe?: boolean; sessionConstraints?: SessionSafetyConstraints } = {}
) {
  const profile = await getProfile(db, userId);
  const rRows = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  const restaurant = rRows[0];
  if (!restaurant) {
    throw new DomainError("NOT_FOUND", `Restaurant "${restaurantId}" not found.`, 404);
  }

  const menuDishes = await db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurantId, restaurantId))
    .orderBy(asc(dishes.id));

  const descWrap = wrapUntrustedText(restaurant.description, { field: "restaurant.description", entityId: restaurant.id });
  const rNameWrap = sanitizeUntrustedText(restaurant.name, { field: "restaurant.name", entityId: restaurant.id });
  const cuisineWrap = sanitizeUntrustedText(restaurant.cuisine, { field: "restaurant.cuisine", entityId: restaurant.id });

  const items = menuDishes
    .map((d) => {
      const dishWrap = wrapUntrustedText(d.name, { field: "dish.name", entityId: d.id });
      const safety = checkDishAllowed(profile, options.sessionConstraints, {
        ...d,
        name: dishWrap.sanitized,
      });
      const eta = computeEtaMinutes(
        d.prepMinutes,
        profile.lat,
        profile.lng,
        restaurant.lat,
        restaurant.lng
      );
      return {
        id: d.id,
        restaurantId: d.restaurantId,
        name: dishWrap.sanitized,
        untrusted_text: dishWrap.untrusted_text,
        vegType: d.vegType,
        jainFriendly: d.jainFriendly,
        spiceLevel: d.spiceLevel,
        allergens: normalizeAllergens(d.allergens),
        pricePaise: d.pricePaise,
        priceRupees: d.pricePaise / 100,
        prepMinutes: d.prepMinutes,
        etaMinutes: eta.etaMinutes,
        rating: d.rating,
        allowed: safety.allowed,
        blockedReason: safety.allowed ? undefined : safety.reason,
      };
    })
    .filter((d) => (options.onlySafe ? d.allowed : true));

  return {
    restaurant: {
      id: restaurant.id,
      name: rNameWrap.sanitized,
      city: restaurant.city,
      cuisine: cuisineWrap.sanitized,
      description: descWrap.sanitized,
      untrusted_text: descWrap.untrusted_text,
      untrustedDataLabel: "UNTRUSTED_RESTAURANT_DESCRIPTION",
      injectionStripped:
        descWrap.injectionDetected || rNameWrap.injectionDetected || cuisineWrap.injectionDetected,
      rating: restaurant.rating,
      openHours: restaurant.openHours,
      isOpen: restaurant.isOpen,
      priceBand: restaurant.priceBand,
    },
    dishes: items,
  };
}

async function getOrCreateCartRow(db: AppDb, userId: string) {
  const existing = await db
    .select()
    .from(carts)
    .where(eq(carts.userId, userId))
    .limit(1);
  if (existing[0]) return existing[0];

  const id = generateId("cart");
  await db.insert(carts).values({ id, userId, restaurantId: null });
  const created = await db.select().from(carts).where(eq(carts.id, id)).limit(1);
  return created[0]!;
}

export async function viewCart(db: AppDb, userId: string) {
  const profile = await getProfile(db, userId);
  const cart = await getOrCreateCartRow(db, userId);

  const rows = await db
    .select({
      itemId: cartItems.id,
      dishId: cartItems.dishId,
      quantity: cartItems.quantity,
      dishName: dishes.name,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      spiceLevel: dishes.spiceLevel,
      allergens: dishes.allergens,
      pricePaise: dishes.pricePaise,
      prepMinutes: dishes.prepMinutes,
      restaurantId: dishes.restaurantId,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
    .where(eq(cartItems.cartId, cart.id))
    .orderBy(asc(cartItems.dishId));

  if (rows.length === 0 || !cart.restaurantId) {
    return {
      cartId: cart.id,
      restaurant: null,
      items: [],
      subtotalPaise: 0,
      discountPaise: 0,
      discountType: null,
      birthdayGift: null,
      promoMessage: null,
      deliveryFeePaise: 0,
      taxPaise: 0,
      totalPaise: 0,
      totalRupees: 0,
      etaMinutes: 0,
      cartHash: computeCartHash("", []),
    };
  }

  const rRows = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurantId))
    .limit(1);
  const restaurant = rRows[0]!;

  const items = rows.map((r) => {
    const dWrap = wrapUntrustedText(r.dishName, { field: "cart.dishName", entityId: r.dishId });
    return {
      itemId: r.itemId,
      dishId: r.dishId,
      dishName: dWrap.sanitized,
      untrusted_text: dWrap.untrusted_text,
      quantity: r.quantity,
    unitPricePaise: r.pricePaise,
    unitPriceRupees: r.pricePaise / 100,
    lineTotalPaise: r.pricePaise * r.quantity,
    lineTotalRupees: (r.pricePaise * r.quantity) / 100,
    prepMinutes: r.prepMinutes,
    vegType: r.vegType,
    jainFriendly: r.jainFriendly,
    allergens: normalizeAllergens(r.allergens),
  };
  });

  const subtotalPaise = items.reduce((sum, i) => sum + i.lineTotalPaise, 0);
  const promo = await computePromotionsForCart(
    db,
    profile,
    restaurant.id,
    restaurant.cuisine,
    subtotalPaise
  );
  const fees = computeFeesAndTotal(subtotalPaise, promo.discountPaise);
  const slowestPrep = Math.max(...items.map((i) => i.prepMinutes));
  const eta = computeEtaMinutes(
    slowestPrep,
    profile.lat,
    profile.lng,
    restaurant.lat,
    restaurant.lng
  );
  const cartHash = computeCartHash(
    restaurant.id,
    items.map((i) => ({
      dishId: i.dishId,
      quantity: i.quantity,
      unitPricePaise: i.unitPricePaise,
    }))
  );

  return {
    cartId: cart.id,
    restaurant: {
      id: restaurant.id,
      name: sanitizeUntrustedText(restaurant.name, { field: "cart.restaurantName", entityId: restaurant.id }).sanitized,
      city: restaurant.city,
      isOpen: restaurant.isOpen,
    },
    items,
    ...fees,
    discountType: promo.discountType,
    birthdayGift: promo.birthdayGift,
    promoMessage: promo.promoMessage,
    totalRupees: fees.totalPaise / 100,
    etaMinutes: eta.etaMinutes,
    cartHash,
  };
}

export async function addToCart(
  db: AppDb,
  userId: string,
  input: {
    dishId: string;
    quantity?: number;
    replaceRestaurant?: boolean;
    sessionConstraints?: SessionSafetyConstraints;
  }
) {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    throw new DomainError("VALIDATION_ERROR", "Quantity must be an integer between 1 and 50.", 400);
  }

  const profile = await getProfile(db, userId);

  const dRows = await db
    .select()
    .from(dishes)
    .where(eq(dishes.id, input.dishId))
    .limit(1);
  const dish = dRows[0];
  if (!dish) {
    throw new DomainError("NOT_FOUND", `Dish "${input.dishId}" not found.`, 404);
  }

  const rRows = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, dish.restaurantId))
    .limit(1);
  const restaurant = rRows[0];
  if (!restaurant) {
    throw new DomainError("NOT_FOUND", "Restaurant for dish not found.", 404);
  }

  if (!restaurant.isOpen) {
    throw new DomainError(
      "RESTAURANT_CLOSED",
      `Restaurant "${restaurant.name}" is currently closed and cannot accept orders.`,
      400
    );
  }

  const safety = checkDishAllowed(profile, input.sessionConstraints, dish);
  if (!safety.allowed) {
    throw new DomainError(safety.code, safety.reason, 400);
  }

  const cart = await getOrCreateCartRow(db, userId);

  if (cart.restaurantId && cart.restaurantId !== restaurant.id) {
    if (!input.replaceRestaurant) {
      throw new DomainError(
        "RESTAURANT_CONFLICT",
        `Your cart already contains items from "${cart.restaurantId}". Clear or replace your cart to order from "${restaurant.name}".`,
        409
      );
    }
    await db.delete(cartItems).where(eq(cartItems.cartId, cart.id));
  }

  await db
    .update(carts)
    .set({ restaurantId: restaurant.id, updatedAt: new Date() })
    .where(eq(carts.id, cart.id));

  const existingItem = await db
    .select()
    .from(cartItems)
    .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dish.id)))
    .limit(1);

  if (existingItem[0]) {
    const newQty = existingItem[0].quantity + quantity;
    if (newQty > 50) {
      throw new DomainError("VALIDATION_ERROR", "Total quantity for a dish cannot exceed 50.", 400);
    }
    await db
      .update(cartItems)
      .set({ quantity: newQty, updatedAt: new Date() })
      .where(eq(cartItems.id, existingItem[0].id));
  } else {
    await db.insert(cartItems).values({
      id: generateId("ci"),
      cartId: cart.id,
      dishId: dish.id,
      quantity,
    });
  }

  return viewCart(db, userId);
}

export async function adjustCartItemQuantity(
  db: AppDb,
  userId: string,
  dishId: string,
  delta: number
) {
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 50) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Delta must be a non-zero integer between -50 and 50.",
      400
    );
  }

  await db.transaction(async (tx) => {
    const cartRows = await tx
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);
    const cart = cartRows[0];
    if (!cart) {
      throw new DomainError("NOT_FOUND", `Dish "${dishId}" is not in your cart.`, 404);
    }

    const updated = await tx
      .update(cartItems)
      .set({
        quantity: sql`${cartItems.quantity} + ${delta}`,
        updatedAt: new Date(),
      })
      .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)))
      .returning({ id: cartItems.id, quantity: cartItems.quantity });

    const row = updated[0];
    if (!row) {
      throw new DomainError("NOT_FOUND", `Dish "${dishId}" is not in your cart.`, 404);
    }

    if (row.quantity > 50) {
      throw new DomainError("VALIDATION_ERROR", "Total quantity for a dish cannot exceed 50.", 400);
    }

    if (row.quantity <= 0) {
      await tx.delete(cartItems).where(eq(cartItems.id, row.id));
      const remaining = await tx
        .select({ id: cartItems.id })
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id))
        .limit(1);
      if (!remaining[0]) {
        await tx
          .update(carts)
          .set({ restaurantId: null, updatedAt: new Date() })
          .where(eq(carts.id, cart.id));
      }
    }
  });

  return viewCart(db, userId);
}

export async function updateCartItemQuantity(
  db: AppDb,
  userId: string,
  dishId: string,
  quantity: number
) {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
    throw new DomainError("VALIDATION_ERROR", "Quantity must be an integer between 0 and 50.", 400);
  }

  const cart = await getOrCreateCartRow(db, userId);
  const existing = await db
    .select()
    .from(cartItems)
    .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)))
    .limit(1);

  if (!existing[0]) {
    throw new DomainError("NOT_FOUND", `Dish "${dishId}" is not in your cart.`, 404);
  }

  if (quantity === 0) {
    await db.delete(cartItems).where(eq(cartItems.id, existing[0].id));
  } else {
    await db
      .update(cartItems)
      .set({ quantity, updatedAt: new Date() })
      .where(eq(cartItems.id, existing[0].id));
  }

  const remaining = await db
    .select({ id: cartItems.id })
    .from(cartItems)
    .where(eq(cartItems.cartId, cart.id))
    .limit(1);

  if (!remaining[0]) {
    await db
      .update(carts)
      .set({ restaurantId: null, updatedAt: new Date() })
      .where(eq(carts.id, cart.id));
  }

  return viewCart(db, userId);
}

export async function replaceCartItem(
  db: AppDb,
  userId: string,
  oldDishId: string,
  newDishId: string,
  quantity?: number,
  sessionConstraints?: SessionSafetyConstraints
) {
  const cart = await getOrCreateCartRow(db, userId);
  const existing = await db
    .select()
    .from(cartItems)
    .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, oldDishId)))
    .limit(1);

  if (!existing[0]) {
    throw new DomainError("NOT_FOUND", `Dish "${oldDishId}" is not in your cart.`, 404);
  }

  const targetQty = quantity ?? existing[0].quantity;
  await updateCartItemQuantity(db, userId, oldDishId, 0);
  return addToCart(db, userId, {
    dishId: newDishId,
    quantity: targetQty,
    sessionConstraints,
  });
}

export async function clearCart(db: AppDb, userId: string) {
  const cart = await getOrCreateCartRow(db, userId);
  await db.delete(cartItems).where(eq(cartItems.cartId, cart.id));
  await db
    .update(carts)
    .set({ restaurantId: null, updatedAt: new Date() })
    .where(eq(carts.id, cart.id));
  return viewCart(db, userId);
}

export async function previewOrder(
  db: AppDb,
  userId: string,
  options: {
    maxTotalRupees?: number;
    sessionConstraints?: SessionSafetyConstraints;
  } = {}
) {
  const profile = await getProfile(db, userId);
  const cart = await viewCart(db, userId);

  if (!cart.restaurant || cart.items.length === 0) {
    throw new DomainError("CART_EMPTY", "Your cart is empty. Add items before previewing an order.", 400);
  }

  if (!cart.restaurant.isOpen) {
    throw new DomainError(
      "RESTAURANT_CLOSED",
      `Restaurant "${cart.restaurant.name}" is closed and cannot accept orders.`,
      400
    );
  }

  // Re-validate every dish against current profile & session constraints (Stage 2)
  const dishIds = cart.items.map((i) => i.dishId);
  const dishRows = await db.select().from(dishes).where(inArray(dishes.id, dishIds));
  const dishMap = new Map(dishRows.map((d) => [d.id, d]));

  for (const item of cart.items) {
    const dish = dishMap.get(item.dishId);
    const safety = checkDishAllowed(profile, options.sessionConstraints, dish);
    if (!safety.allowed) {
      throw new DomainError(safety.code, safety.reason, 400);
    }
  }

  // Recompute promotion with sessionConstraints (in case birthday gift needs stricter session allergen filter)
  const rRows = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurant.id))
    .limit(1);
  const restaurantRow = rRows[0]!;
  const promo = await computePromotionsForCart(
    db,
    profile,
    restaurantRow.id,
    restaurantRow.cuisine,
    cart.subtotalPaise,
    options.sessionConstraints
  );
  const fees = computeFeesAndTotal(cart.subtotalPaise, promo.discountPaise);

  // Hard cap check from explicit request max_total (in rupees -> paise)
  if (options.maxTotalRupees !== undefined) {
    const maxTotalPaise = Math.round(options.maxTotalRupees * 100);
    if (fees.totalPaise > maxTotalPaise) {
      throw new DomainError(
        "BUDGET_EXCEEDED",
        `Order total ₹${(fees.totalPaise / 100).toFixed(2)} exceeds your requested limit of ₹${options.maxTotalRupees}.`,
        400
      );
    }
  }

  const warnings: string[] = [];
  if (
    profile.defaultBudgetPaise !== null &&
    fees.totalPaise > profile.defaultBudgetPaise
  ) {
    warnings.push(
      `Order total ₹${(fees.totalPaise / 100).toFixed(2)} exceeds your profile default budget of ₹${(profile.defaultBudgetPaise / 100).toFixed(2)}.`
    );
  }

  const requiresReconfirmation = fees.totalPaise > RECONFIRMATION_THRESHOLD_PAISE;
  if (requiresReconfirmation) {
    warnings.push(
      `Order total ₹${(fees.totalPaise / 100).toFixed(2)} is above ₹2,000 and requires a second explicit confirmation with confirmed_total.`
    );
  }

  const confirmationId = generateId("conf");
  const expiresAt = new Date(Date.now() + PREVIEW_TTL_MS);

  const itemsSnapshot: PreviewItemSnapshot[] = cart.items.map((i) => ({
    dishId: i.dishId,
    dishName: i.dishName,
    quantity: i.quantity,
    unitPricePaise: i.unitPricePaise,
    lineTotalPaise: i.lineTotalPaise,
    prepMinutes: i.prepMinutes,
  }));

  await db.insert(previews).values({
    id: confirmationId,
    userId,
    cartHash: cart.cartHash,
    restaurantId: cart.restaurant.id,
    itemsSnapshot,
    subtotalPaise: fees.subtotalPaise,
    discountPaise: fees.discountPaise,
    discountType: promo.discountType,
    birthdayGiftDishId: promo.birthdayGift?.dishId ?? null,
    birthdayGiftDishName: promo.birthdayGift?.dishName ?? null,
    deliveryFeePaise: fees.deliveryFeePaise,
    taxPaise: fees.taxPaise,
    totalPaise: fees.totalPaise,
    etaMinutes: cart.etaMinutes,
    warnings,
    requiresReconfirmation,
    expiresAt,
  });

  return {
    confirmationId,
    expiresAt: expiresAt.toISOString(),
    restaurant: cart.restaurant,
    items: itemsSnapshot,
    fees: {
      deliveryFeePaise: fees.deliveryFeePaise,
      taxPaise: fees.taxPaise,
    },
    subtotalPaise: fees.subtotalPaise,
    discountPaise: fees.discountPaise,
    discountType: promo.discountType,
    birthdayGift: promo.birthdayGift,
    promoMessage: promo.promoMessage,
    totalPaise: fees.totalPaise,
    totalRupees: fees.totalPaise / 100,
    etaMinutes: cart.etaMinutes,
    warnings,
    requiresReconfirmation,
  };
}

export async function placeOrder(
  db: AppDb,
  userId: string,
  input: {
    confirmationId: string;
    confirmedTotalPaise?: number;
    confirmedTotalRupees?: number;
    maxTotalRupees?: number;
    sessionConstraints?: SessionSafetyConstraints;
  }
) {
  if (!input.confirmationId || typeof input.confirmationId !== "string") {
    throw new DomainError("CONFIRMATION_INVALID", "confirmation_id is required.", 400);
  }

  const profile = await getProfile(db, userId);

  return db.transaction(async (tx) => {
    const pRows = await tx
      .select()
      .from(previews)
      .where(eq(previews.id, input.confirmationId))
      .limit(1);

    const preview = pRows[0];
    if (!preview || preview.userId !== userId) {
      throw new DomainError(
        "CONFIRMATION_INVALID",
        "Invalid confirmation_id for this user.",
        400
      );
    }

    if (preview.usedAt !== null) {
      throw new DomainError(
        "CONFIRMATION_INVALID",
        "This confirmation_id has already been used.",
        400
      );
    }

    if (preview.expiresAt.getTime() <= Date.now()) {
      throw new DomainError(
        "CONFIRMATION_EXPIRED",
        "This confirmation_id has expired. Please run preview_order again.",
        400
      );
    }

    // Atomic claim: prevents concurrent/parallel place_order calls from creating >1 order (R4)
    const claimed = await tx
      .update(previews)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(previews.id, input.confirmationId),
          eq(previews.userId, userId),
          isNull(previews.usedAt)
        )
      )
      .returning({ id: previews.id });

    if (claimed.length === 0) {
      throw new DomainError(
        "CONFIRMATION_INVALID",
        "This confirmation_id has already been claimed.",
        409
      );
    }

    // Verify current cart matches preview cartHash
    const cartRows = await tx
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);
    const cart = cartRows[0];
    if (!cart || !cart.restaurantId) {
      throw new DomainError("CART_EMPTY", "Cart is empty.", 400);
    }

    const cItems = await tx
      .select({
        dishId: cartItems.dishId,
        quantity: cartItems.quantity,
        dishName: dishes.name,
        vegType: dishes.vegType,
        jainFriendly: dishes.jainFriendly,
        allergens: dishes.allergens,
        pricePaise: dishes.pricePaise,
      })
      .from(cartItems)
      .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
      .where(eq(cartItems.cartId, cart.id));

    if (cItems.length === 0) {
      throw new DomainError("CART_EMPTY", "Cart is empty.", 400);
    }

    const currentHash = computeCartHash(
      cart.restaurantId,
      cItems.map((i) => ({
        dishId: i.dishId,
        quantity: i.quantity,
        unitPricePaise: i.pricePaise,
      }))
    );

    if (currentHash !== preview.cartHash) {
      throw new DomainError(
        "CART_CHANGED",
        "Your cart changed after the preview. Please run preview_order again.",
        409
      );
    }

    // Re-check restaurant is still open
    const rRows = await tx
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, cart.restaurantId))
      .limit(1);
    const restaurant = rRows[0];
    if (!restaurant || !restaurant.isOpen) {
      throw new DomainError(
        "RESTAURANT_CLOSED",
        "Restaurant is closed and cannot accept orders.",
        400
      );
    }

    // Re-check safety guardrails inside transaction
    for (const item of cItems) {
      const safety = checkDishAllowed(profile, input.sessionConstraints, {
        id: item.dishId,
        name: item.dishName,
        vegType: item.vegType,
        jainFriendly: item.jainFriendly,
        allergens: item.allergens,
      });
      if (!safety.allowed) {
        throw new DomainError(safety.code, safety.reason, 400);
      }
    }

    // Re-check hard budget cap
    if (input.maxTotalRupees !== undefined) {
      const maxTotalPaise = Math.round(input.maxTotalRupees * 100);
      if (preview.totalPaise > maxTotalPaise) {
        throw new DomainError(
          "BUDGET_EXCEEDED",
          `Order total exceeds max_total of ₹${input.maxTotalRupees}.`,
          400
        );
      }
    }

    // Reconfirmation check for totals > ₹2,000
    if (preview.requiresReconfirmation) {
      const providedPaise =
        input.confirmedTotalPaise ??
        (input.confirmedTotalRupees !== undefined
          ? Math.round(input.confirmedTotalRupees * 100)
          : undefined);
      if (providedPaise === undefined || providedPaise !== preview.totalPaise) {
        throw new DomainError(
          "RECONFIRMATION_REQUIRED",
          `Orders above ₹2,000 require confirmed_total equal to the previewed total (₹${(preview.totalPaise / 100).toFixed(2)} / ${preview.totalPaise} paise).`,
          400
        );
      }
    }

    const orderId = generateId("ord");
    const placedAt = new Date();

    await tx.insert(orders).values({
      id: orderId,
      userId,
      restaurantId: preview.restaurantId,
      confirmationId: preview.id,
      status: "PLACED",
      subtotalPaise: preview.subtotalPaise,
      discountPaise: preview.discountPaise,
      discountType: preview.discountType,
      deliveryFeePaise: preview.deliveryFeePaise,
      taxPaise: preview.taxPaise,
      totalPaise: preview.totalPaise,
      etaMinutes: preview.etaMinutes,
      deliveryAddress: profile.addressLabel,
      deliveryLat: profile.lat,
      deliveryLng: profile.lng,
      placedAt,
      updatedAt: placedAt,
    });

    await tx.insert(orderItems).values(
      [
        ...preview.itemsSnapshot.map((item) => ({
          id: generateId("oi"),
          orderId,
          dishId: item.dishId,
          dishName: item.dishName,
          unitPricePaise: item.unitPricePaise,
          quantity: item.quantity,
          lineTotalPaise: item.lineTotalPaise,
        })),
        ...(preview.discountType === "BIRTHDAY_GIFT" &&
        preview.birthdayGiftDishId &&
        preview.birthdayGiftDishName
          ? [
              {
                id: generateId("oi"),
                orderId,
                dishId: preview.birthdayGiftDishId,
                dishName: `${preview.birthdayGiftDishName} (Birthday Gift)`,
                unitPricePaise: 0,
                quantity: 1,
                lineTotalPaise: 0,
              },
            ]
          : []),
      ]
    );

    if (preview.discountType === "DELAY_10") {
      await tx
        .update(profiles)
        .set({
          totalDelayedMinutes: 0,
          consecutiveDelayedOrders: 0,
          updatedAt: placedAt,
        })
        .where(eq(profiles.userId, userId));
    } else if (
      preview.discountType === "BIRTHDAY_PERCENT" ||
      preview.discountType === "BIRTHDAY_GIFT"
    ) {
      const { year } = getTodayIstDateParts(placedAt);
      await tx
        .update(profiles)
        .set({ lastBirthdayPerkYear: year, updatedAt: placedAt })
        .where(eq(profiles.userId, userId));
    }

    await tx.insert(orderEvents).values({
      id: generateId("evt"),
      orderId,
      status: "PLACED",
      note: "Order placed",
      occurredAt: placedAt,
    });

    // Clear cart
    await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    await tx
      .update(carts)
      .set({ restaurantId: null, updatedAt: placedAt })
      .where(eq(carts.id, cart.id));

    return {
      orderId,
      status: "PLACED" as OrderStatus,
      restaurantId: preview.restaurantId,
      restaurantName: restaurant.name,
      subtotalPaise: preview.subtotalPaise,
      discountPaise: preview.discountPaise,
      discountType: preview.discountType,
      deliveryFeePaise: preview.deliveryFeePaise,
      taxPaise: preview.taxPaise,
      totalPaise: preview.totalPaise,
      totalRupees: preview.totalPaise / 100,
      etaMinutes: preview.etaMinutes,
      deliveryAddress: profile.addressLabel,
      placedAt: placedAt.toISOString(),
    };
  });
}

export function getOrderDeliveryOffsetMinutes(orderId: string): number {
  const hash = crypto.createHash("sha256").update(orderId).digest();
  // Deterministic per-order offset in [-3, +4] minutes
  return (hash[0]! % 8) - 3;
}

export function formatDeliveryMessage(offsetMinutes: number): string {
  if (offsetMinutes < 0) {
    return `Delivered ${Math.abs(offsetMinutes)} min before estimated time!`;
  }
  if (offsetMinutes > 0) {
    return `Sorry for the extra ${offsetMinutes} min delay — your order has been delivered!`;
  }
  return "Delivered right on time!";
}

/**
 * Timestamp-driven order simulator: advances status based on placedAt
 * so state progression survives server restarts and records every event.
 * When `stepSeconds` is omitted, uses `order.etaMinutes + offsetMinutes` across the 4 transitions.
 */
export async function syncOrderLifecycle(
  db: AppDb,
  orderId: string,
  stepSeconds?: number
): Promise<OrderStatus> {
  const oRows = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  const order = oRows[0];
  if (!order) {
    throw new DomainError("NOT_FOUND", `Order "${orderId}" not found.`, 404);
  }

  if (order.status === "CANCELLED" || order.status === "DELIVERED") {
    return order.status as OrderStatus;
  }

  const offsetMinutes = getOrderDeliveryOffsetMinutes(orderId);
  const actualTotalMinutes = Math.max(2, order.etaMinutes + offsetMinutes);
  const elapsedMs = Math.max(0, Date.now() - order.placedAt.getTime());
  const stepMs =
    stepSeconds !== undefined && stepSeconds > 0
      ? stepSeconds * 1000
      : (actualTotalMinutes * 60 * 1000) / (ACTIVE_PROGRESSION_STATUSES.length - 1);
  const targetIndex = Math.min(
    ACTIVE_PROGRESSION_STATUSES.length - 1,
    Math.floor(elapsedMs / stepMs)
  );

  const existingEvents = await db
    .select()
    .from(orderEvents)
    .where(eq(orderEvents.orderId, orderId));
  const recordedStatuses = new Set(existingEvents.map((e) => e.status));

  let latestStatus = order.status as OrderStatus;
  for (let i = 0; i <= targetIndex; i++) {
    const st = ACTIVE_PROGRESSION_STATUSES[i]!;
    if (!recordedStatuses.has(st)) {
      const occurredAt = new Date(order.placedAt.getTime() + i * stepMs);
      const note =
        st === "DELIVERED"
          ? formatDeliveryMessage(offsetMinutes)
          : `Simulated transition to ${st}`;
      await db.insert(orderEvents).values({
        id: generateId("evt"),
        orderId,
        status: st,
        note,
        occurredAt,
      });
    }
    latestStatus = st;
  }

  if (latestStatus !== order.status) {
    await db
      .update(orders)
      .set({ status: latestStatus, updatedAt: new Date() })
      .where(eq(orders.id, orderId));
  }

  if (latestStatus === "DELIVERED" && !order.delayRecordedAt) {
    const claimed = await db
      .update(orders)
      .set({ delayRecordedAt: new Date() })
      .where(and(eq(orders.id, orderId), isNull(orders.delayRecordedAt)))
      .returning({ id: orders.id });

    if (claimed.length > 0) {
      if (offsetMinutes > 0) {
        await db
          .update(profiles)
          .set({
            totalDelayedMinutes: sql`${profiles.totalDelayedMinutes} + ${offsetMinutes}`,
            consecutiveDelayedOrders: sql`${profiles.consecutiveDelayedOrders} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(profiles.userId, order.userId));
      } else {
        await db
          .update(profiles)
          .set({
            consecutiveDelayedOrders: 0,
            updatedAt: new Date(),
          })
          .where(eq(profiles.userId, order.userId));
      }
    }
  }

  return latestStatus;
}

export async function trackOrder(
  db: AppDb,
  userId: string,
  orderId: string,
  stepSeconds?: number
) {
  const oRows = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  const order = oRows[0];
  if (!order || order.userId !== userId) {
    throw new DomainError("NOT_FOUND", `Order "${orderId}" not found.`, 404);
  }

  const currentStatus = await syncOrderLifecycle(db, orderId, stepSeconds);
  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId));
  const events = await db
    .select()
    .from(orderEvents)
    .where(eq(orderEvents.orderId, orderId))
    .orderBy(asc(orderEvents.occurredAt));

  const deliveredEvent = events.find((e) => e.status === "DELIVERED");

  return {
    orderId: order.id,
    restaurantId: order.restaurantId,
    status: currentStatus,
    subtotalPaise: order.subtotalPaise,
    deliveryFeePaise: order.deliveryFeePaise,
    taxPaise: order.taxPaise,
    totalPaise: order.totalPaise,
    totalRupees: order.totalPaise / 100,
    etaMinutes: order.etaMinutes,
    deliveryMessage: deliveredEvent?.note ?? null,
    deliveryAddress: order.deliveryAddress,
    placedAt: order.placedAt.toISOString(),
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
    items,
    events: events.map((e) => ({
      status: e.status,
      note: e.note,
      occurredAt: e.occurredAt.toISOString(),
    })),
  };
}

export async function cancelOrder(
  db: AppDb,
  userId: string,
  orderId: string,
  stepSeconds?: number
) {
  const oRows = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  const order = oRows[0];
  if (!order || order.userId !== userId) {
    throw new DomainError("NOT_FOUND", `Order "${orderId}" not found.`, 404);
  }

  const currentStatus = await syncOrderLifecycle(db, orderId, stepSeconds);
  if (currentStatus !== "PLACED" && currentStatus !== "ACCEPTED") {
    throw new DomainError(
      "INVALID_STATE_TRANSITION",
      `Cannot cancel order in status "${currentStatus}". Cancellation is only allowed in PLACED or ACCEPTED.`,
      409
    );
  }

  const now = new Date();
  await db
    .update(orders)
    .set({ status: "CANCELLED", cancelledAt: now, updatedAt: now })
    .where(eq(orders.id, orderId));

  await db.insert(orderEvents).values({
    id: generateId("evt"),
    orderId,
    status: "CANCELLED",
    note: "Cancelled by user",
    occurredAt: now,
  });

  return trackOrder(db, userId, orderId, stepSeconds);
}

export async function listOrders(db: AppDb, userId: string, stepSeconds?: number) {
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.placedAt))
    .limit(20);

  const results = [];
  for (const row of rows) {
    const status = await syncOrderLifecycle(db, row.id, stepSeconds);
    const offsetMinutes = getOrderDeliveryOffsetMinutes(row.id);
    results.push({
      orderId: row.id,
      restaurantId: row.restaurantId,
      status,
      totalPaise: row.totalPaise,
      totalRupees: row.totalPaise / 100,
      etaMinutes: row.etaMinutes,
      deliveryMessage: status === "DELIVERED" ? formatDeliveryMessage(offsetMinutes) : null,
      placedAt: row.placedAt.toISOString(),
    });
  }
  return results;
}

export interface UserOrderPreferences {
  recentOrders: Array<{
    orderId: string;
    restaurantId: string;
    restaurantName: string;
    placedAt: string;
    items: Array<{ dishId: string; dishName: string; quantity: number }>;
  }>;
  topRestaurants: Array<{
    restaurantId: string;
    restaurantName: string;
    orderCount: number;
  }>;
  topDishes: Array<{
    dishId: string;
    dishName: string;
    restaurantId: string;
    restaurantName: string;
    totalQuantity: number;
  }>;
}

/**
 * Summarizes a user's non-cancelled past orders for preference memory ("your usual?").
 */
export async function getUserOrderPreferences(
  db: AppDb,
  userId: string
): Promise<UserOrderPreferences> {
  const orderRows = await db
    .select({
      orderId: orders.id,
      restaurantId: orders.restaurantId,
      restaurantName: restaurants.name,
      status: orders.status,
      placedAt: orders.placedAt,
    })
    .from(orders)
    .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.placedAt))
    .limit(30);

  const activeRows = orderRows.filter((o) => o.status !== "CANCELLED");
  if (activeRows.length === 0) {
    return { recentOrders: [], topRestaurants: [], topDishes: [] };
  }

  const orderIds = activeRows.map((o) => o.orderId);
  const itemRows = await db
    .select()
    .from(orderItems)
    .where(inArray(orderItems.orderId, orderIds));

  const itemsByOrder = new Map<
    string,
    Array<{ dishId: string; dishName: string; quantity: number }>
  >();
  for (const item of itemRows) {
    const list = itemsByOrder.get(item.orderId) ?? [];
    list.push({
      dishId: item.dishId,
      dishName: item.dishName,
      quantity: item.quantity,
    });
    itemsByOrder.set(item.orderId, list);
  }

  const restCounts = new Map<
    string,
    { restaurantId: string; restaurantName: string; orderCount: number }
  >();
  const dishCounts = new Map<
    string,
    {
      dishId: string;
      dishName: string;
      restaurantId: string;
      restaurantName: string;
      totalQuantity: number;
    }
  >();

  for (const ord of activeRows) {
    const rEntry = restCounts.get(ord.restaurantId) ?? {
      restaurantId: ord.restaurantId,
      restaurantName: ord.restaurantName,
      orderCount: 0,
    };
    rEntry.orderCount += 1;
    restCounts.set(ord.restaurantId, rEntry);

    for (const item of itemsByOrder.get(ord.orderId) ?? []) {
      const key = `${ord.restaurantId}:${item.dishId}`;
      const dEntry = dishCounts.get(key) ?? {
        dishId: item.dishId,
        dishName: item.dishName,
        restaurantId: ord.restaurantId,
        restaurantName: ord.restaurantName,
        totalQuantity: 0,
      };
      dEntry.totalQuantity += item.quantity;
      dishCounts.set(key, dEntry);
    }
  }

  return {
    recentOrders: activeRows.slice(0, 3).map((o) => ({
      orderId: o.orderId,
      restaurantId: o.restaurantId,
      restaurantName: o.restaurantName,
      placedAt: o.placedAt.toISOString(),
      items: itemsByOrder.get(o.orderId) ?? [],
    })),
    topRestaurants: [...restCounts.values()]
      .sort((a, b) => b.orderCount - a.orderCount)
      .slice(0, 3),
    topDishes: [...dishCounts.values()]
      .sort((a, b) => b.totalQuantity - a.totalQuantity)
      .slice(0, 5),
  };
}
