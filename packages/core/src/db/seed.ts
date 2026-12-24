import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { createDb, type AppDb } from "./index.js";
import { dishes, restaurants } from "./schema.js";

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export function resolveDataDir(explicitDir?: string): string {
  if (explicitDir) return explicitDir;
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), "data"),
    path.resolve(__dirname, "../../../../data"),
    path.resolve(__dirname, "../../../data"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "restaurants.json"))) {
      return dir;
    }
  }
  throw new Error(`Could not locate /data directory. Tried: ${candidates.join(", ")}`);
}

export async function seedDatabase(
  db: AppDb,
  dataDir?: string
): Promise<{ restaurantsCount: number; dishesCount: number }> {
  const dir = resolveDataDir(dataDir);
  const rawRestaurants: RawRestaurant[] = JSON.parse(
    fs.readFileSync(path.join(dir, "restaurants.json"), "utf8")
  );
  const rawDishes: RawDish[] = JSON.parse(
    fs.readFileSync(path.join(dir, "dishes.json"), "utf8")
  );

  const rRows = rawRestaurants.map((r) => ({
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.description,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    openHours: r.open_hours,
    isOpen: r.is_open,
    priceBand: r.price_band,
  }));

  for (let i = 0; i < rRows.length; i += 50) {
    const chunk = rRows.slice(i, i + 50);
    await db
      .insert(restaurants)
      .values(chunk)
      .onConflictDoUpdate({
        target: restaurants.id,
        set: {
          name: sql`excluded.name`,
          city: sql`excluded.city`,
          cuisine: sql`excluded.cuisine`,
          description: sql`excluded.description`,
          lat: sql`excluded.lat`,
          lng: sql`excluded.lng`,
          rating: sql`excluded.rating`,
          openHours: sql`excluded.open_hours`,
          isOpen: sql`excluded.is_open`,
          priceBand: sql`excluded.price_band`,
        },
      });
  }

  const dRows = rawDishes.map((d) => ({
    id: d.id,
    restaurantId: d.restaurant_id,
    name: d.name,
    vegType: d.veg_type,
    jainFriendly: d.jain_friendly,
    spiceLevel: d.spice_level,
    allergens: d.allergens,
    pricePaise: Math.round(d.price * 100),
    prepMinutes: d.prep_minutes,
    rating: d.rating,
  }));

  for (let i = 0; i < dRows.length; i += 200) {
    const chunk = dRows.slice(i, i + 200);
    await db
      .insert(dishes)
      .values(chunk)
      .onConflictDoUpdate({
        target: dishes.id,
        set: {
          restaurantId: sql`excluded.restaurant_id`,
          name: sql`excluded.name`,
          vegType: sql`excluded.veg_type`,
          jainFriendly: sql`excluded.jain_friendly`,
          spiceLevel: sql`excluded.spice_level`,
          allergens: sql`excluded.allergens`,
          pricePaise: sql`excluded.price_paise`,
          prepMinutes: sql`excluded.prep_minutes`,
          rating: sql`excluded.rating`,
        },
      });
  }

  const [{ count: rCount }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(restaurants);
  const [{ count: dCount }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(dishes);

  return { restaurantsCount: rCount, dishesCount: dCount };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const conn = await createDb();
  try {
    const result = await seedDatabase(conn.db);
    console.log(
      `Seeded ${result.restaurantsCount} restaurants and ${result.dishesCount} dishes.`
    );
  } finally {
    await conn.close();
  }
}
