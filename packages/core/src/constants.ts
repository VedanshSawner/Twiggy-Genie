export const CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Pune",
  "Chennai",
] as const;

export type City = (typeof CITIES)[number];

/**
 * Default delivery coordinates (city centroids) used when a user or eval token
 * is created with only a city name.
 */
export const CITY_DEFAULT_COORDS: Record<City, { lat: number; lng: number; address: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, address: "MG Road, Bengaluru" },
  Mumbai: { lat: 19.076, lng: 72.8777, address: "Bandra West, Mumbai" },
  Delhi: { lat: 28.6139, lng: 77.209, address: "Connaught Place, New Delhi" },
  Hyderabad: { lat: 17.385, lng: 78.4867, address: "Banjara Hills, Hyderabad" },
  Pune: { lat: 18.5204, lng: 73.8567, address: "Koregaon Park, Pune" },
  Chennai: { lat: 13.0827, lng: 80.2707, address: "T. Nagar, Chennai" },
};

export const DIET_VALUES = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIET_VALUES)[number];

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const CANONICAL_ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;
export type CanonicalAllergen = (typeof CANONICAL_ALLERGENS)[number];

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ACTIVE_PROGRESSION_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

export const DELIVERY_FEE_PAISE = 3000; // ₹30
export const TAX_RATE_BPS = 500; // 5.00% GST
export const RECONFIRMATION_THRESHOLD_PAISE = 200000; // ₹2,000
export const PREVIEW_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const DEFAULT_DELIVERY_SPEED_KMH = 25;
export const DEFAULT_SIM_STEP_SECONDS = 15;
