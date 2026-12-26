import crypto from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import rateLimit from "express-rate-limit";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import {
  addToCart,
  adjustCartItemQuantity,
  authenticateBearerToken,
  cancelOrder,
  clearCart,
  createApiTokenForUser,
  createEvalUserAndToken,
  DomainError,
  getMenu,
  getProfile,
  getUserOrderPreferences,
  listOrders,
  loginUser,
  placeOrder,
  previewOrder,
  replaceCartItem,
  searchRestaurants,
  signSessionCookie,
  signupUser,
  trackOrder,
  updateCartItemQuantity,
  updateProfile,
  verifySessionCookie,
  viewCart,
  type AppDb,
  type UserProfileDTO,
} from "@twiggy/core";
import { createMcpServerForUser } from "./mcp.js";

const SESSION_COOKIE_NAME = "twiggy_session";

interface AuthedRequest extends Request {
  user?: UserProfileDTO;
}

interface McpSessionEntry {
  userId: string;
  transport: StreamableHTTPServerTransport;
}

function cookieOptions() {
  const isProd = process.env.COOKIE_SECURE === "true" || process.env.NODE_ENV === "production";
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isProd,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/",
  };
}

export function createApp(db: AppDb): express.Express {
  const app = express();

  app.use(
    cors({
      origin: process.env.CORS_ORIGIN || "http://localhost:3000",
      credentials: true,
    })
  );
  app.use(cookieParser());
  app.use(express.json({ limit: "1mb" }));

  const evalLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: { code: "RATE_LIMITED", message: "Too many eval token requests." },
  });

  async function resolveUser(req: Request): Promise<UserProfileDTO | null> {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
      const token = authHeader.slice(7).trim();
      return authenticateBearerToken(db, token);
    }
    const cookieVal = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const userId = verifySessionCookie(cookieVal);
    if (!userId) return null;
    try {
      return await getProfile(db, userId);
    } catch {
      return null;
    }
  }

  async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
    const user = await resolveUser(req);
    if (!user) {
      res.status(401).json({ code: "UNAUTHORIZED", message: "Authentication required." });
      return;
    }
    req.user = user;
    next();
  }

  async function requireBearerOnly(req: AuthedRequest, res: Response, next: NextFunction) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.toLowerCase().startsWith("bearer ")) {
      res.status(401).json({ code: "UNAUTHORIZED", message: "Bearer token required." });
      return;
    }
    const token = authHeader.slice(7).trim();
    const user = await authenticateBearerToken(db, token);
    if (!user) {
      res.status(401).json({ code: "UNAUTHORIZED", message: "Invalid or expired bearer token." });
      return;
    }
    req.user = user;
    next();
  }

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // --- Auth & Eval Routes ---
  app.post("/api/auth/signup", async (req, res, next) => {
    try {
      const { user, token } = await signupUser(db, req.body);
      res.cookie(SESSION_COOKIE_NAME, signSessionCookie(user.userId), cookieOptions());
      res.status(201).json({ user, token });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/auth/login", async (req, res, next) => {
    try {
      const { user, token } = await loginUser(db, req.body);
      res.cookie(SESSION_COOKIE_NAME, signSessionCookie(user.userId), cookieOptions());
      res.json({ user, token });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/auth/logout", (_req, res) => {
    res.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
    res.json({ ok: true });
  });

  app.get("/api/me", requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.user });
  });

  app.patch("/api/me", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const updated = await updateProfile(db, req.user!.userId, req.body);
      res.json({ user: updated });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/me/token", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const token = await createApiTokenForUser(db, req.user!.userId, "web-mcp");
      res.json({ token });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/me/preferences", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const preferences = await getUserOrderPreferences(db, req.user!.userId);
      res.json({ preferences });
    } catch (err) {
      next(err);
    }
  });

  // Required test contract
  app.post("/api/eval/token", evalLimiter, async (req, res, next) => {
    try {
      const { token } = await createEvalUserAndToken(db, req.body);
      res.status(201).json({ token });
    } catch (err) {
      next(err);
    }
  });

  // --- Commerce REST Routes (thin adapters over @twiggy/core) ---
  app.get("/api/restaurants", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const q = req.query;
      const list = await searchRestaurants(db, req.user!.userId, {
        city: typeof q.city === "string" ? q.city : undefined,
        query: typeof q.query === "string" ? q.query : undefined,
        cuisine: typeof q.cuisine === "string" ? q.cuisine : undefined,
        vegOnly: q.veg_only === "true",
        maxPriceRupees: q.max_price ? Number(q.max_price) : undefined,
        minRating: q.min_rating ? Number(q.min_rating) : undefined,
        maxSpiceLevel: q.max_spice ? Number(q.max_spice) : undefined,
        maxEtaMinutes: q.max_eta ? Number(q.max_eta) : undefined,
        includeClosed: q.include_closed === "true",
      });
      res.json({ restaurants: list });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/restaurants/:id/menu", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const menu = await getMenu(db, req.user!.userId, String(req.params.id), {
        onlySafe: req.query.only_safe === "true",
      });
      res.json(menu);
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/cart", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const cart = await viewCart(db, req.user!.userId);
      res.json(cart);
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/cart/items", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const cart = await addToCart(db, req.user!.userId, {
        dishId: req.body.dishId ?? req.body.dish_id,
        quantity: req.body.quantity,
        replaceRestaurant: req.body.replaceRestaurant ?? req.body.replace_restaurant,
      });
      res.json(cart);
    } catch (err) {
      next(err);
    }
  });

  app.patch("/api/cart/items/:dishId", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const dishId = String(req.params.dishId);
      const cart =
        req.body.delta !== undefined
          ? await adjustCartItemQuantity(db, req.user!.userId, dishId, Number(req.body.delta))
          : await updateCartItemQuantity(db, req.user!.userId, dishId, Number(req.body.quantity));
      res.json(cart);
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/cart/replace", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const cart = await replaceCartItem(
        db,
        req.user!.userId,
        req.body.oldDishId,
        req.body.newDishId,
        req.body.quantity
      );
      res.json(cart);
    } catch (err) {
      next(err);
    }
  });

  app.delete("/api/cart", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const cart = await clearCart(db, req.user!.userId);
      res.json(cart);
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/orders/preview", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const preview = await previewOrder(db, req.user!.userId, {
        maxTotalRupees: req.body?.maxTotalRupees ?? req.body?.max_total_rupees,
      });
      res.json(preview);
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/orders", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const order = await placeOrder(db, req.user!.userId, {
        confirmationId: req.body?.confirmationId ?? req.body?.confirmation_id,
        confirmedTotalPaise: req.body?.confirmedTotalPaise ?? req.body?.confirmed_total_paise,
        confirmedTotalRupees: req.body?.confirmedTotalRupees ?? req.body?.confirmed_total_rupees,
        maxTotalRupees: req.body?.maxTotalRupees ?? req.body?.max_total_rupees,
      });
      res.status(201).json(order);
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/orders", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const ordersList = await listOrders(db, req.user!.userId);
      res.json({ orders: ordersList });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/orders/:id", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const order = await trackOrder(db, req.user!.userId, String(req.params.id));
      res.json(order);
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/orders/:id/cancel", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const cancelled = await cancelOrder(db, req.user!.userId, String(req.params.id));
      res.json(cancelled);
    } catch (err) {
      next(err);
    }
  });

  // --- Remote MCP Server at /mcp (Streamable HTTP) ---
  const mcpSessions = new Map<string, McpSessionEntry>();

  app.post("/mcp", requireBearerOnly, async (req: AuthedRequest, res) => {
    const userId = req.user!.userId;
    const sessionId = req.headers["mcp-session-id"] as string | undefined;

    if (sessionId) {
      const entry = mcpSessions.get(sessionId);
      if (!entry) {
        res.status(404).json({
          jsonrpc: "2.0",
          error: { code: -32001, message: "MCP session not found." },
          id: null,
        });
        return;
      }
      if (entry.userId !== userId) {
        res.status(403).json({
          jsonrpc: "2.0",
          error: { code: -32003, message: "MCP session belongs to another user." },
          id: null,
        });
        return;
      }
      await entry.transport.handleRequest(req, res, req.body);
      return;
    }

    if (!isInitializeRequest(req.body)) {
      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32600, message: "Bad Request: No valid session ID or initialize request." },
        id: null,
      });
      return;
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (sid) => {
        mcpSessions.set(sid, { userId, transport });
      },
    });

    transport.onclose = () => {
      if (transport.sessionId) {
        mcpSessions.delete(transport.sessionId);
      }
    };

    const mcpServer = createMcpServerForUser(db, userId);
    await mcpServer.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  app.get("/mcp", requireBearerOnly, async (req: AuthedRequest, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    const entry = sessionId ? mcpSessions.get(sessionId) : undefined;
    if (!entry) {
      res.status(400).json({ error: "Invalid or missing mcp-session-id." });
      return;
    }
    if (entry.userId !== req.user!.userId) {
      res.status(403).json({ error: "MCP session belongs to another user." });
      return;
    }
    await entry.transport.handleRequest(req, res);
  });

  app.delete("/mcp", requireBearerOnly, async (req: AuthedRequest, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    const entry = sessionId ? mcpSessions.get(sessionId) : undefined;
    if (!entry) {
      res.status(404).json({ error: "Session not found." });
      return;
    }
    if (entry.userId !== req.user!.userId) {
      res.status(403).json({ error: "MCP session belongs to another user." });
      return;
    }
    await entry.transport.handleRequest(req, res);
    mcpSessions.delete(sessionId!);
  });

  // Error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DomainError) {
      res.status(err.statusCode).json({
        code: err.code,
        message: err.message,
        details: err.details,
      });
      return;
    }
    console.error("Unhandled server error:", err);
    res.status(500).json({
      code: "INTERNAL_ERROR",
      message: "An unexpected server error occurred.",
    });
  });

  return app;
}
