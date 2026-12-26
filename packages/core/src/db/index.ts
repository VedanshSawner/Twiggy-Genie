import path from "node:path";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import { Pool } from "pg";
import * as schema from "./schema.js";

export type AppDb = NodePgDatabase<typeof schema>;

export interface DbConnection {
  db: AppDb;
  close: () => Promise<void>;
}

const DDL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE,
    password_hash TEXT,
    name TEXT NOT NULL,
    is_eval BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS profiles (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    diet TEXT NOT NULL DEFAULT 'veg',
    allergens JSONB NOT NULL DEFAULT '[]'::jsonb,
    default_budget_paise INTEGER,
    city TEXT NOT NULL DEFAULT 'Bengaluru',
    address_label TEXT NOT NULL,
    lat DOUBLE PRECISION NOT NULL,
    lng DOUBLE PRECISION NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS api_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL DEFAULT 'default',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ
  )`,
  `CREATE TABLE IF NOT EXISTS restaurants (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    city TEXT NOT NULL,
    cuisine TEXT NOT NULL,
    description TEXT NOT NULL,
    lat DOUBLE PRECISION NOT NULL,
    lng DOUBLE PRECISION NOT NULL,
    rating DOUBLE PRECISION NOT NULL,
    open_hours TEXT NOT NULL,
    is_open BOOLEAN NOT NULL,
    price_band INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS dishes (
    id TEXT PRIMARY KEY,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    veg_type TEXT NOT NULL,
    jain_friendly BOOLEAN NOT NULL,
    spice_level INTEGER NOT NULL,
    allergens JSONB NOT NULL DEFAULT '[]'::jsonb,
    price_paise INTEGER NOT NULL,
    prep_minutes INTEGER NOT NULL,
    rating DOUBLE PRECISION NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS carts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    restaurant_id TEXT REFERENCES restaurants(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS cart_items (
    id TEXT PRIMARY KEY,
    cart_id TEXT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
    dish_id TEXT NOT NULL REFERENCES dishes(id),
    quantity INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS cart_items_cart_dish_idx ON cart_items(cart_id, dish_id)`,
  `CREATE TABLE IF NOT EXISTS previews (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    cart_hash TEXT NOT NULL,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
    items_snapshot JSONB NOT NULL,
    subtotal_paise INTEGER NOT NULL,
    delivery_fee_paise INTEGER NOT NULL,
    tax_paise INTEGER NOT NULL,
    total_paise INTEGER NOT NULL,
    eta_minutes INTEGER NOT NULL,
    warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
    requires_reconfirmation BOOLEAN NOT NULL DEFAULT false,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
    confirmation_id TEXT NOT NULL UNIQUE REFERENCES previews(id),
    status TEXT NOT NULL,
    subtotal_paise INTEGER NOT NULL,
    delivery_fee_paise INTEGER NOT NULL,
    tax_paise INTEGER NOT NULL,
    total_paise INTEGER NOT NULL,
    eta_minutes INTEGER NOT NULL,
    delivery_address TEXT NOT NULL,
    delivery_lat DOUBLE PRECISION NOT NULL,
    delivery_lng DOUBLE PRECISION NOT NULL,
    placed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    cancelled_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS order_items (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    dish_id TEXT NOT NULL REFERENCES dishes(id),
    dish_name TEXT NOT NULL,
    unit_price_paise INTEGER NOT NULL,
    quantity INTEGER NOT NULL,
    line_total_paise INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS order_events (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    note TEXT,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `ALTER TABLE profiles ADD COLUMN IF NOT EXISTS birth_date TEXT`,
  `ALTER TABLE profiles ADD COLUMN IF NOT EXISTS total_delayed_minutes INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE profiles ADD COLUMN IF NOT EXISTS consecutive_delayed_orders INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE profiles ADD COLUMN IF NOT EXISTS last_birthday_perk_year INTEGER`,
  `ALTER TABLE previews ADD COLUMN IF NOT EXISTS discount_paise INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE previews ADD COLUMN IF NOT EXISTS discount_type TEXT`,
  `ALTER TABLE previews ADD COLUMN IF NOT EXISTS birthday_gift_dish_id TEXT`,
  `ALTER TABLE previews ADD COLUMN IF NOT EXISTS birthday_gift_dish_name TEXT`,
  `ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_paise INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_type TEXT`,
  `ALTER TABLE orders ADD COLUMN IF NOT EXISTS delay_recorded_at TIMESTAMPTZ`,
];

export async function ensureSchema(db: AppDb): Promise<void> {
  for (const stmt of DDL_STATEMENTS) {
    await db.execute(stmt);
  }
}

export async function createDb(databaseUrl?: string): Promise<DbConnection> {
  const url = databaseUrl ?? process.env.DATABASE_URL;
  if (url && (url.startsWith("postgres://") || url.startsWith("postgresql://"))) {
    const pool = new Pool({ connectionString: url });
    const db = drizzlePg(pool, { schema });
    await ensureSchema(db);
    return {
      db,
      close: () => pool.end(),
    };
  }

  const pgliteTarget =
    url === "memory://"
      ? undefined
      : url || path.resolve(process.cwd(), ".pglite");
  const client = pgliteTarget ? new PGlite(pgliteTarget) : new PGlite();
  await client.waitReady;
  const db = drizzlePglite(client, { schema }) as unknown as AppDb;
  await ensureSchema(db);
  return {
    db,
    close: () => client.close(),
  };
}

export { schema };
