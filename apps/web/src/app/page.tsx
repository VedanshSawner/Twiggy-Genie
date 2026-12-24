"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import React, { useCallback, useEffect, useMemo, useState } from "react";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Pune", "Chennai"] as const;
const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;

interface UserProfile {
  userId: string;
  email: string | null;
  name: string;
  diet: (typeof DIETS)[number];
  allergens: string[];
  defaultBudgetPaise: number | null;
  city: (typeof CITIES)[number];
  addressLabel: string;
}

interface CartState {
  restaurant: { id: string; name: string; city: string; isOpen: boolean } | null;
  items: Array<{
    dishId: string;
    dishName: string;
    quantity: number;
    unitPriceRupees: number;
    lineTotalRupees: number;
  }>;
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  totalRupees: number;
  etaMinutes: number;
}

interface OrderSummary {
  orderId: string;
  restaurantId: string;
  status: string;
  totalRupees: number;
  etaMinutes: number;
  deliveryMessage?: string | null;
  placedAt: string;
}

export default function HomePage() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [authError, setAuthError] = useState<string | null>(null);

  // Auth form fields
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [city, setCity] = useState<(typeof CITIES)[number]>("Bengaluru");
  const [diet, setDiet] = useState<(typeof DIETS)[number]>("veg");
  const [allergensInput, setAllergensInput] = useState("");
  const [budgetInput, setBudgetInput] = useState("500");

  // Profile editor toggle
  const [showProfile, setShowProfile] = useState(false);

  // Cart & Orders
  const [cart, setCart] = useState<CartState | null>(null);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [inputText, setInputText] = useState("");

  const refreshCommerceState = useCallback(async (activeToken: string | null) => {
    const headers: Record<string, string> = activeToken
      ? { Authorization: `Bearer ${activeToken}` }
      : {};
    try {
      const [cRes, oRes] = await Promise.all([
        fetch(`${API_URL}/api/cart`, { credentials: "include", headers }),
        fetch(`${API_URL}/api/orders`, { credentials: "include", headers }),
      ]);
      if (cRes.ok) setCart((await cRes.json()) as CartState);
      if (oRes.ok) {
        const data = (await oRes.json()) as { orders: OrderSummary[] };
        setOrders(data.orders);
      }
    } catch {
      // ignore transient network errors
    }
  }, []);

  // Load existing session on mount
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_URL}/api/me`, { credentials: "include" });
        if (res.ok) {
          const data = (await res.json()) as { user: UserProfile };
          setUser(data.user);
          setCity(data.user.city);
          setDiet(data.user.diet);
          setAllergensInput(data.user.allergens.join(", "));
          setBudgetInput(
            data.user.defaultBudgetPaise ? String(data.user.defaultBudgetPaise / 100) : ""
          );
          const tokRes = await fetch(`${API_URL}/api/me/token`, {
            method: "POST",
            credentials: "include",
          });
          if (tokRes.ok) {
            const tokData = (await tokRes.json()) as { token: string };
            setToken(tokData.token);
            await refreshCommerceState(tokData.token);
          }
        }
      } catch {
        // not logged in
      }
    })();
  }, [refreshCommerceState]);

  // Auto-poll active orders every 5s so simulated status updates (PLACED -> ... -> DELIVERED) appear live
  useEffect(() => {
    const hasActiveOrder = orders.some(
      (o) => o.status !== "DELIVERED" && o.status !== "CANCELLED"
    );
    if (!user || !hasActiveOrder) return;
    const timer = setInterval(() => {
      void refreshCommerceState(token);
    }, 5000);
    return () => clearInterval(timer);
  }, [user, orders, token, refreshCommerceState]);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        body: () => ({ token, profileDiet: user?.diet }),
      }),
    [token, user?.diet]
  );

  const { messages, sendMessage, status, error: chatError } = useChat({
    transport,
    onFinish: () => {
      void refreshCommerceState(token);
    },
  });

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    const endpoint = authMode === "signup" ? "/api/auth/signup" : "/api/auth/login";
    const payload =
      authMode === "signup"
        ? {
            email,
            password,
            name,
            city,
            diet,
            allergens: allergensInput
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
            defaultBudgetRupees: budgetInput ? Number(budgetInput) : undefined,
          }
        : { email, password };

    const res = await fetch(`${API_URL}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      setAuthError(data.message || "Authentication failed");
      return;
    }
    setUser(data.user);
    setToken(data.token);
    setCity(data.user.city);
    setDiet(data.user.diet);
    setAllergensInput((data.user.allergens || []).join(", "));
    setBudgetInput(
      data.user.defaultBudgetPaise ? String(data.user.defaultBudgetPaise / 100) : ""
    );
    await refreshCommerceState(data.token);
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch(`${API_URL}/api/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      credentials: "include",
      body: JSON.stringify({
        city,
        diet,
        allergens: allergensInput
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        defaultBudgetRupees: budgetInput ? Number(budgetInput) : null,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { user: UserProfile };
      setUser(data.user);
      setShowProfile(false);
    }
  }

  async function handleLogout() {
    await fetch(`${API_URL}/api/auth/logout`, {
      method: "POST",
      credentials: "include",
    });
    setUser(null);
    setToken(null);
    setCart(null);
    setOrders([]);
  }

  async function handleCartQty(dishId: string, quantity: number) {
    await fetch(`${API_URL}/api/cart/items/${dishId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      credentials: "include",
      body: JSON.stringify({ quantity }),
    });
    await refreshCommerceState(token);
  }

  async function handleCancelOrder(orderId: string) {
    await fetch(`${API_URL}/api/orders/${orderId}/cancel`, {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: "include",
    });
    await refreshCommerceState(token);
  }

  if (!user) {
    return (
      <main style={{ maxWidth: 440, margin: "64px auto", padding: 24, background: "#111827", borderRadius: 12, border: "1px solid #1f2937" }}>
        <h1 style={{ margin: "0 0 8px", fontSize: 24 }}>Twiggy Genie</h1>
        <p style={{ margin: "0 0 20px", color: "#94a3b8", fontSize: 14 }}>
          {authMode === "login" ? "Sign in to order with Genie" : "Create your dietary profile"}
        </p>

        <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          <button
            type="button"
            onClick={() => setAuthMode("login")}
            style={{
              flex: 1,
              padding: "8px 12px",
              borderRadius: 8,
              border: "1px solid #374151",
              background: authMode === "login" ? "#f97316" : "#1f2937",
              color: "#fff",
              fontWeight: 600,
            }}
          >
            Log In
          </button>
          <button
            type="button"
            onClick={() => setAuthMode("signup")}
            style={{
              flex: 1,
              padding: "8px 12px",
              borderRadius: 8,
              border: "1px solid #374151",
              background: authMode === "signup" ? "#f97316" : "#1f2937",
              color: "#fff",
              fontWeight: 600,
            }}
          >
            Sign Up
          </button>
        </div>

        <form onSubmit={handleAuthSubmit} style={{ display: "grid", gap: 12 }}>
          {authMode === "signup" && (
            <input
              id="auth-name"
              name="name"
              autoComplete="name"
              placeholder="Full Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              style={{ padding: 10, borderRadius: 8, border: "1px solid #374151", background: "#0b0f19", color: "#fff" }}
            />
          )}
          <input
            id="auth-email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            style={{ padding: 10, borderRadius: 8, border: "1px solid #374151", background: "#0b0f19", color: "#fff" }}
          />
          <input
            id="auth-password"
            name="password"
            type="password"
            autoComplete={authMode === "signup" ? "new-password" : "current-password"}
            placeholder="Password (min 8 chars)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            style={{ padding: 10, borderRadius: 8, border: "1px solid #374151", background: "#0b0f19", color: "#fff" }}
          />
          {authMode === "signup" && (
            <>
              <select
                id="auth-city"
                name="city"
                value={city}
                onChange={(e) => setCity(e.target.value as (typeof CITIES)[number])}
                style={{ padding: 10, borderRadius: 8, border: "1px solid #374151", background: "#0b0f19", color: "#fff" }}
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              <select
                id="auth-diet"
                name="diet"
                value={diet}
                onChange={(e) => setDiet(e.target.value as (typeof DIETS)[number])}
                style={{ padding: 10, borderRadius: 8, border: "1px solid #374151", background: "#0b0f19", color: "#fff" }}
              >
                {DIETS.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
              <input
                id="auth-allergens"
                name="allergens"
                placeholder="Allergens (comma-separated, e.g. peanut, dairy)"
                value={allergensInput}
                onChange={(e) => setAllergensInput(e.target.value)}
                style={{ padding: 10, borderRadius: 8, border: "1px solid #374151", background: "#0b0f19", color: "#fff" }}
              />
              <input
                id="auth-budget"
                name="budget"
                type="number"
                placeholder="Default Budget (₹)"
                value={budgetInput}
                onChange={(e) => setBudgetInput(e.target.value)}
                style={{ padding: 10, borderRadius: 8, border: "1px solid #374151", background: "#0b0f19", color: "#fff" }}
              />
            </>
          )}
          {authError && <p style={{ color: "#f87171", margin: 0, fontSize: 13 }}>{authError}</p>}
          <button
            type="submit"
            style={{
              padding: 12,
              borderRadius: 8,
              border: "none",
              background: "#f97316",
              color: "#fff",
              fontWeight: 600,
            }}
          >
            {authMode === "login" ? "Log In" : "Create Account"}
          </button>
        </form>
      </main>
    );
  }

  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 360px", height: "100vh", overflow: "hidden" }}>
      {/* Left: Chat with Genie */}
      <section style={{ display: "flex", flexDirection: "column", borderRight: "1px solid #1f2937", height: "100vh" }}>
        <header style={{ padding: "14px 20px", borderBottom: "1px solid #1f2937", display: "flex", justifyContent: "space-between", alignItems: "center", background: "#111827" }}>
          <div>
            <strong style={{ fontSize: 18 }}>Twiggy Genie</strong>
            <span style={{ marginLeft: 12, fontSize: 13, color: "#94a3b8" }}>
              {user.city} · {user.diet.toUpperCase()}
              {user.allergens.length > 0 ? ` · No ${user.allergens.join(", ")}` : ""}
            </span>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              onClick={() => setShowProfile((v) => !v)}
              style={{ padding: "6px 12px", borderRadius: 6, border: "1px solid #374151", background: "#1f2937", color: "#fff", fontSize: 13 }}
            >
              Profile
            </button>
            <button
              type="button"
              onClick={handleLogout}
              style={{ padding: "6px 12px", borderRadius: 6, border: "1px solid #374151", background: "#1f2937", color: "#cbd5e1", fontSize: 13 }}
            >
              Log out
            </button>
          </div>
        </header>

        {showProfile && (
          <form onSubmit={handleSaveProfile} style={{ padding: 16, background: "#111827", borderBottom: "1px solid #1f2937", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <select id="profile-city" name="city" value={city} onChange={(e) => setCity(e.target.value as (typeof CITIES)[number])} style={{ padding: 6, borderRadius: 6, background: "#0b0f19", color: "#fff", border: "1px solid #374151" }}>
              {CITIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <select id="profile-diet" name="diet" value={diet} onChange={(e) => setDiet(e.target.value as (typeof DIETS)[number])} style={{ padding: 6, borderRadius: 6, background: "#0b0f19", color: "#fff", border: "1px solid #374151" }}>
              {DIETS.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            <input
              id="profile-allergens"
              name="allergens"
              placeholder="Allergens"
              value={allergensInput}
              onChange={(e) => setAllergensInput(e.target.value)}
              style={{ padding: 6, borderRadius: 6, background: "#0b0f19", color: "#fff", border: "1px solid #374151", width: 180 }}
            />
            <input
              id="profile-budget"
              name="budget"
              type="number"
              placeholder="Budget ₹"
              value={budgetInput}
              onChange={(e) => setBudgetInput(e.target.value)}
              style={{ padding: 6, borderRadius: 6, background: "#0b0f19", color: "#fff", border: "1px solid #374151", width: 100 }}
            />
            <button type="submit" style={{ padding: "6px 14px", borderRadius: 6, border: "none", background: "#f97316", color: "#fff", fontWeight: 600 }}>
              Save
            </button>
          </form>
        )}

        <div style={{ flex: 1, overflowY: "auto", padding: 20, display: "flex", flexDirection: "column", gap: 14 }}>
          {messages.length === 0 && (
            <div style={{ color: "#94a3b8", textAlign: "center", marginTop: 48 }}>
              Ask Genie for food—e.g. &ldquo;something spicy under Rs 300 in 30 minutes, no peanuts&rdquo;.
            </div>
          )}

          {messages.map((m) => (
            <div
              key={m.id}
              style={{
                alignSelf: m.role === "user" ? "flex-end" : "flex-start",
                maxWidth: "82%",
                background: m.role === "user" ? "#f97316" : "#111827",
                border: m.role === "user" ? "none" : "1px solid #1f2937",
                padding: "12px 14px",
                borderRadius: 12,
              }}
            >
              {m.parts.map((part, idx) => {
                if (part.type === "text") {
                  return (
                    <div key={idx} style={{ whiteSpace: "pre-wrap", lineHeight: 1.5, fontSize: 14 }}>
                      {part.text}
                    </div>
                  );
                }
                const anyPart = part as Record<string, unknown>;
                if (
                  typeof anyPart.type === "string" &&
                  (anyPart.type.startsWith("tool-") || anyPart.type === "dynamic-tool")
                ) {
                  const toolName =
                    anyPart.type === "dynamic-tool"
                      ? String(anyPart.toolName)
                      : anyPart.type.replace(/^tool-/, "");
                  return (
                    <details
                      key={idx}
                      style={{
                        marginTop: 8,
                        marginBottom: 4,
                        background: "#0b0f19",
                        border: "1px solid #374151",
                        borderRadius: 8,
                        padding: "6px 10px",
                        fontSize: 12,
                      }}
                    >
                      <summary style={{ cursor: "pointer", color: "#fb923c", fontWeight: 600 }}>
                        Tool: {toolName} ({String(anyPart.state ?? "done")})
                      </summary>
                      <pre style={{ overflowX: "auto", margin: "6px 0 0", color: "#cbd5e1" }}>
                        {JSON.stringify({ input: anyPart.input, output: anyPart.output }, null, 2)}
                      </pre>
                    </details>
                  );
                }
                return null;
              })}
            </div>
          ))}

          {chatError && (
            <div style={{ color: "#f87171", fontSize: 13 }}>Error: {chatError.message}</div>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!inputText.trim() || status === "streaming") return;
            void sendMessage({ text: inputText });
            setInputText("");
          }}
          style={{ padding: 14, borderTop: "1px solid #1f2937", display: "flex", gap: 10, background: "#111827" }}
        >
          <input
            id="chat-message"
            name="message"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder="Ask Genie what you'd like to eat..."
            style={{ flex: 1, padding: 12, borderRadius: 8, border: "1px solid #374151", background: "#0b0f19", color: "#fff" }}
          />
          <button
            type="button"
            disabled={status === "streaming" || !cart || cart.items.length === 0}
            onClick={() => void sendMessage({ text: "yes" })}
            style={{
              padding: "0 14px",
              borderRadius: 8,
              border: "1px solid #22c55e",
              background: "#14532d",
              color: "#dcfce7",
              fontWeight: 600,
              opacity: !cart || cart.items.length === 0 ? 0.4 : 1,
            }}
          >
            Confirm
          </button>
          <button
            type="submit"
            disabled={status === "streaming"}
            style={{
              padding: "0 18px",
              borderRadius: 8,
              border: "none",
              background: "#f97316",
              color: "#fff",
              fontWeight: 600,
            }}
          >
            {status === "streaming" ? "..." : "Send"}
          </button>
        </form>
      </section>

      {/* Right: Live Cart & Orders */}
      <aside style={{ padding: 20, overflowY: "auto", background: "#0f172a", display: "flex", flexDirection: "column", gap: 20 }}>
        <div>
          <h2 style={{ margin: "0 0 10px", fontSize: 16 }}>Live Cart</h2>
          {!cart || cart.items.length === 0 ? (
            <p style={{ color: "#94a3b8", fontSize: 13 }}>Your cart is empty.</p>
          ) : (
            <div style={{ background: "#111827", border: "1px solid #1f2937", borderRadius: 10, padding: 14 }}>
              <div style={{ fontWeight: 600, marginBottom: 8 }}>{cart.restaurant?.name}</div>
              {cart.items.map((item) => (
                <div key={item.dishId} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13, marginBottom: 8 }}>
                  <span>{item.dishName}</span>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button type="button" onClick={() => void handleCartQty(item.dishId, item.quantity - 1)} style={{ padding: "2px 6px", background: "#1f2937", color: "#fff", border: "1px solid #374151", borderRadius: 4 }}>-</button>
                    <span>{item.quantity}</span>
                    <button type="button" onClick={() => void handleCartQty(item.dishId, item.quantity + 1)} style={{ padding: "2px 6px", background: "#1f2937", color: "#fff", border: "1px solid #374151", borderRadius: 4 }}>+</button>
                    <span style={{ minWidth: 48, textAlign: "right" }}>₹{item.lineTotalRupees}</span>
                  </div>
                </div>
              ))}
              <hr style={{ borderColor: "#1f2937", margin: "10px 0" }} />
              <div style={{ fontSize: 13, display: "flex", justifyContent: "space-between", color: "#94a3b8" }}>
                <span>Delivery + GST</span>
                <span>₹{((cart.deliveryFeePaise + cart.taxPaise) / 100).toFixed(2)}</span>
              </div>
              <div style={{ fontSize: 15, fontWeight: 700, display: "flex", justifyContent: "space-between", marginTop: 6 }}>
                <span>Total (ETA {cart.etaMinutes}m)</span>
                <span>₹{cart.totalRupees.toFixed(2)}</span>
              </div>
            </div>
          )}
        </div>

        <div>
          <h2 style={{ margin: "0 0 10px", fontSize: 16 }}>Orders</h2>
          {orders.length === 0 ? (
            <p style={{ color: "#94a3b8", fontSize: 13 }}>No orders yet.</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {orders.map((o) => (
                <div key={o.orderId} style={{ background: "#111827", border: "1px solid #1f2937", borderRadius: 10, padding: 12, fontSize: 13 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600 }}>
                    <span>{o.orderId}</span>
                    <span style={{ color: o.status === "CANCELLED" ? "#f87171" : "#4ade80" }}>{o.status}</span>
                  </div>
                  <div style={{ color: "#94a3b8", marginTop: 4 }}>
                    ₹{o.totalRupees.toFixed(2)} · ETA {o.etaMinutes}m
                  </div>
                  {o.deliveryMessage && (
                    <div style={{ color: "#86efac", marginTop: 4, fontSize: 12 }}>
                      {o.deliveryMessage}
                    </div>
                  )}
                  {(o.status === "PLACED" || o.status === "ACCEPTED") && (
                    <button
                      type="button"
                      onClick={() => void handleCancelOrder(o.orderId)}
                      style={{ marginTop: 8, padding: "4px 10px", borderRadius: 6, border: "1px solid #ef4444", background: "transparent", color: "#f87171", fontSize: 12 }}
                    >
                      Cancel Order
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
