"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import {
  CheckCircle2,
  Clock,
  History,
  LogOut,
  MapPin,
  Mic,
  MicOff,
  Minus,
  PackageCheck,
  Plus,
  Send,
  ShieldAlert,
  ShoppingBag,
  Sparkles,
  Square,
  Trash2,
  UserCog,
  UtensilsCrossed,
  Volume2,
  VolumeX,
  Wrench,
  XCircle,
} from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sanitizeToolDisplayText, sanitizeToolTraceValue } from "@/lib/ui-sanitize";
import {
  buildPreviewReadback,
  createSpeechOutputController,
  createVoiceRecognitionController,
  getSpeechRecognitionCtor,
  loadVoiceOutputEnabled,
  saveVoiceOutputEnabled,
  shouldAutoSendVoiceTranscript,
  VOICE_LANGS,
  type VoiceInputState,
  type VoiceLang,
} from "@/lib/voice";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Pune", "Chennai"] as const;
const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
const ORDER_STEPS = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

const STARTER_PROMPTS = [
  "Something spicy under ₹300 in 30 minutes, no peanuts",
  "Get me a light Jain lunch",
  "Chicken biryani for two",
  "A dessert under ₹150",
];

type SidebarTab = "cart" | "history" | "profile";

interface UserProfile {
  userId: string;
  email: string | null;
  name: string;
  diet: (typeof DIETS)[number];
  allergens: string[];
  defaultBudgetPaise: number | null;
  birthDate: string | null;
  totalDelayedMinutes: number;
  consecutiveDelayedOrders: number;
  lastBirthdayPerkYear: number | null;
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
  discountPaise?: number;
  discountType?: string | null;
  birthdayGift?: { dishId: string; dishName: string; valuePaise: number } | null;
  promoMessage?: string | null;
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

interface OrderPreferences {
  topRestaurants: Array<{ restaurantId: string; restaurantName: string; orderCount: number }>;
  topDishes: Array<{
    dishId: string;
    dishName: string;
    restaurantName: string;
    totalQuantity: number;
  }>;
}

export default function HomePage() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [authError, setAuthError] = useState<string | null>(null);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [city, setCity] = useState<(typeof CITIES)[number]>("Bengaluru");
  const [diet, setDiet] = useState<(typeof DIETS)[number]>("veg");
  const [allergensInput, setAllergensInput] = useState("");
  const [budgetInput, setBudgetInput] = useState("500");
  const [addressInput, setAddressInput] = useState("");
  const [birthDateInput, setBirthDateInput] = useState("");

  const [activeTab, setActiveTab] = useState<SidebarTab>("cart");
  const [profileSavedMsg, setProfileSavedMsg] = useState<string | null>(null);
  const [cart, setCart] = useState<CartState | null>(null);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [preferences, setPreferences] = useState<OrderPreferences | null>(null);
  const [inputText, setInputText] = useState("");
  const [voiceLang, setVoiceLang] = useState<VoiceLang>("en-IN");
  const [voiceState, setVoiceState] = useState<VoiceInputState>("idle");
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [autoSendVoice, setAutoSendVoice] = useState(false);
  const [voiceOutputEnabled, setVoiceOutputEnabled] = useState(false);
  const [readbackBanner, setReadbackBanner] = useState<string | null>(null);

  const chatEndRef = useRef<HTMLDivElement>(null);
  const tokenRef = useRef<string | null>(null);
  const dietRef = useRef<UserProfile["diet"] | undefined>(undefined);
  const pendingVoiceMetaRef = useRef<{
    source: "typed" | "voice" | "button";
    confidence?: number;
    readbackDelivered?: boolean;
  }>({ source: "typed" });
  const lastVoiceMetaRef = useRef<{ transcript: string; confidence: number } | null>(null);
  const readbackDeliveredRef = useRef(false);
  const voiceCtrlRef = useRef<ReturnType<typeof createVoiceRecognitionController> | null>(null);
  const speechCtrlRef = useRef<ReturnType<typeof createSpeechOutputController> | null>(null);
  tokenRef.current = token;
  dietRef.current = user?.diet;

  useEffect(() => {
    const enabled = loadVoiceOutputEnabled();
    setVoiceOutputEnabled(enabled);
    speechCtrlRef.current = createSpeechOutputController(undefined, enabled);
    return () => {
      speechCtrlRef.current?.stop();
      voiceCtrlRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    speechCtrlRef.current?.setLang(voiceLang);
    voiceCtrlRef.current?.setLang(voiceLang);
  }, [voiceLang]);

  const syncProfileForm = useCallback((u: UserProfile) => {
    setCity(u.city);
    setDiet(u.diet);
    setAllergensInput(u.allergens.join(", "));
    setBudgetInput(u.defaultBudgetPaise ? String(u.defaultBudgetPaise / 100) : "");
    setAddressInput(u.addressLabel);
    setBirthDateInput(u.birthDate ?? "");
  }, []);

  const refreshCommerceState = useCallback(async (activeToken: string | null) => {
    const headers: Record<string, string> = activeToken
      ? { Authorization: `Bearer ${activeToken}` }
      : {};
    try {
      const [cRes, oRes, pRes] = await Promise.all([
        fetch(`${API_URL}/api/cart`, { credentials: "include", headers }),
        fetch(`${API_URL}/api/orders`, { credentials: "include", headers }),
        fetch(`${API_URL}/api/me/preferences`, { credentials: "include", headers }),
      ]);
      if (cRes.ok) setCart((await cRes.json()) as CartState);
      if (oRes.ok) {
        const data = (await oRes.json()) as { orders: OrderSummary[] };
        setOrders(data.orders);
      }
      if (pRes.ok) {
        const data = (await pRes.json()) as { preferences: OrderPreferences };
        setPreferences(data.preferences);
      }
    } catch {
      // ignore transient network errors
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_URL}/api/me`, { credentials: "include" });
        if (res.ok) {
          const data = (await res.json()) as { user: UserProfile };
          setUser(data.user);
          syncProfileForm(data.user);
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
  }, [refreshCommerceState, syncProfileForm]);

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
        body: () => ({
          token: tokenRef.current,
          profileDiet: dietRef.current,
          voiceMeta: pendingVoiceMetaRef.current,
        }),
      }),
    []
  );

  const { messages, sendMessage, status, error: chatError } = useChat({
    transport,
    onFinish: ({ message }) => {
      void refreshCommerceState(token);
      speechCtrlRef.current?.flushStreamingText(voiceLang);
      // Detect preview_order output to deliver spoken + displayed safety readback
      for (const part of message.parts) {
        const anyPart = part as Record<string, unknown>;
        const isPreview =
          anyPart.type === "tool-preview_order" ||
          (anyPart.type === "dynamic-tool" && anyPart.toolName === "preview_order");
        if (isPreview && anyPart.state === "output-available") {
          const out = (anyPart.output ?? {}) as Record<string, unknown>;
          const sc = (out.structuredContent ?? out) as Record<string, unknown>;
          if (typeof sc.confirmationId === "string") {
            const items = Array.isArray(sc.items)
              ? (sc.items as Array<{ dishName?: string; quantity?: number }>).map((i) => ({
                  dishName: String(i.dishName ?? "item"),
                  quantity: Number(i.quantity ?? 1),
                }))
              : [];
            const rb = buildPreviewReadback({
              restaurantName: String(sc.restaurantName ?? "restaurant"),
              items,
              totalPaise: Number(sc.totalPaise ?? 0),
              etaMinutes: typeof sc.etaMinutes === "number" ? sc.etaMinutes : undefined,
              requiresReconfirmation: Boolean(sc.requiresReconfirmation),
            });
            setReadbackBanner(rb);
            readbackDeliveredRef.current = true;
            speechCtrlRef.current?.speakText(rb, voiceLang);
          }
        }
      }
    },
  });

  useEffect(() => {
    const last = messages[messages.length - 1];
    if (!last || last.role !== "assistant") return;
    const text = last.parts
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join(" ");
    if (text) {
      speechCtrlRef.current?.pushFullStreamingText(text, voiceLang);
    }
  }, [messages, voiceLang]);

  function toggleVoiceOutput() {
    const next = !voiceOutputEnabled;
    setVoiceOutputEnabled(next);
    saveVoiceOutputEnabled(next);
    speechCtrlRef.current?.setEnabled(next);
  }

  function sendWithMeta(
    text: string,
    source: "typed" | "voice" | "button",
    confidence?: number
  ) {
    speechCtrlRef.current?.stop();
    speechCtrlRef.current?.resetStream();
    pendingVoiceMetaRef.current = {
      source,
      confidence,
      readbackDelivered: readbackDeliveredRef.current,
    };
    if (source !== "voice") {
      lastVoiceMetaRef.current = null;
    }
    void sendMessage({ text });
    if (source !== "button") {
      setInputText("");
    }
    // Reset readback flag after a user turn uses it
    readbackDeliveredRef.current = false;
  }

  function handleMicToggle() {
    setVoiceError(null);
    speechCtrlRef.current?.stop();
    if (voiceState === "listening") {
      voiceCtrlRef.current?.stop();
      setVoiceState("idle");
      return;
    }
    const ctor = getSpeechRecognitionCtor();
    const ctrl = createVoiceRecognitionController({
      ctor,
      lang: voiceLang,
      onStateChange: (s) => setVoiceState(s),
      onError: (msg) => setVoiceError(msg),
      onTranscript: (ev) => {
        setInputText(ev.transcript);
        if (ev.isFinal) {
          lastVoiceMetaRef.current = {
            transcript: ev.transcript,
            confidence: ev.confidence,
          };
          const lower = ev.transcript.toLowerCase();
          const hasNewConstraints = /\b(bina|no|without|allergic|avoid|veg|jain|budget|under|min|minute)\b|मत|बिना|नहीं/i.test(
            lower
          );
          const looksLikeConfirmation = /^(yes|yeah|ok|okay|confirm|haan|han|hn|theek hai|thik hai|हाँ)\b/i.test(
            lower.trim()
          );
          if (
            shouldAutoSendVoiceTranscript({
              transcript: ev.transcript,
              confidence: ev.confidence,
              autoSendEnabled: autoSendVoice,
              hasNewConstraints,
              looksLikeConfirmation,
            }) &&
            status !== "submitted" &&
            status !== "streaming"
          ) {
            sendWithMeta(ev.transcript, "voice", ev.confidence);
            lastVoiceMetaRef.current = null;
          }
        }
      },
    });
    voiceCtrlRef.current = ctrl;
    ctrl.start();
  }

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, status]);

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
            birthDate: birthDateInput || undefined,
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
    syncProfileForm(data.user);
    await refreshCommerceState(data.token);
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setProfileSavedMsg(null);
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
        addressLabel: addressInput.trim() || undefined,
        allergens: allergensInput
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        defaultBudgetRupees: budgetInput ? Number(budgetInput) : null,
        ...(user?.birthDate ? {} : { birthDate: birthDateInput || null }),
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { user: UserProfile };
      setUser(data.user);
      syncProfileForm(data.user);
      setProfileSavedMsg("Profile updated");
      setTimeout(() => setProfileSavedMsg(null), 2500);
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
    setPreferences(null);
  }

  async function handleCartDelta(dishId: string, delta: number) {
    await fetch(`${API_URL}/api/cart/items/${dishId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      credentials: "include",
      body: JSON.stringify({ delta }),
    });
    await refreshCommerceState(token);
  }

  async function handleClearCart() {
    await fetch(`${API_URL}/api/cart`, {
      method: "DELETE",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: "include",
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
      <main
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 20,
          background:
            "radial-gradient(circle at top, rgba(234, 88, 12, 0.12), transparent 45%), var(--bg-canvas)",
        }}
      >
        <div
          className="tg-card"
          style={{
            width: "100%",
            maxWidth: 440,
            padding: 28,
            boxShadow: "0 20px 50px rgba(0, 0, 0, 0.55)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 8 }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 10,
                background: "var(--accent-soft)",
                border: "1px solid rgba(249, 115, 22, 0.35)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#fb923c",
              }}
            >
              <UtensilsCrossed size={20} />
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, letterSpacing: "-0.02em" }}>
                Twiggy Genie
              </h1>
              <p style={{ margin: 0, color: "var(--text-muted)", fontSize: 13 }}>
                {authMode === "login"
                  ? "Sign in to order safely with Genie"
                  : "Set up your diet & allergen profile"}
              </p>
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 6,
              padding: 4,
              background: "var(--bg-canvas)",
              borderRadius: 10,
              border: "1px solid var(--border-subtle)",
              margin: "20px 0 18px",
            }}
          >
            <button
              type="button"
              onClick={() => setAuthMode("login")}
              style={{
                padding: "8px 12px",
                borderRadius: 7,
                border: "none",
                background: authMode === "login" ? "var(--accent-primary)" : "transparent",
                color: authMode === "login" ? "#fff" : "var(--text-muted)",
                fontWeight: 600,
                fontSize: 13,
              }}
            >
              Log In
            </button>
            <button
              type="button"
              onClick={() => setAuthMode("signup")}
              style={{
                padding: "8px 12px",
                borderRadius: 7,
                border: "none",
                background: authMode === "signup" ? "var(--accent-primary)" : "transparent",
                color: authMode === "signup" ? "#fff" : "var(--text-muted)",
                fontWeight: 600,
                fontSize: 13,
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
                style={{ padding: "11px 12px" }}
              />
            )}
            <input
              id="auth-email"
              name="email"
              type="email"
              autoComplete="email"
              placeholder="Email address"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              style={{ padding: "11px 12px" }}
            />
            <input
              id="auth-password"
              name="password"
              type="password"
              autoComplete={authMode === "signup" ? "new-password" : "current-password"}
              placeholder="Password (min 8 characters)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              style={{ padding: "11px 12px" }}
            />
            {authMode === "signup" && (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <select
                    id="auth-city"
                    name="city"
                    value={city}
                    onChange={(e) => setCity(e.target.value as (typeof CITIES)[number])}
                    style={{ padding: "11px 12px" }}
                  >
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <select
                    id="auth-diet"
                    name="diet"
                    value={diet}
                    onChange={(e) => setDiet(e.target.value as (typeof DIETS)[number])}
                    style={{ padding: "11px 12px" }}
                  >
                    {DIETS.map((d) => (
                      <option key={d} value={d}>
                        {d.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </div>
                <input
                  id="auth-allergens"
                  name="allergens"
                  placeholder="Allergens (e.g. peanut, dairy, gluten)"
                  value={allergensInput}
                  onChange={(e) => setAllergensInput(e.target.value)}
                  style={{ padding: "11px 12px" }}
                />
                <input
                  id="auth-budget"
                  name="budget"
                  type="number"
                  placeholder="Default Budget (₹)"
                  value={budgetInput}
                  onChange={(e) => setBudgetInput(e.target.value)}
                  style={{ padding: "11px 12px" }}
                />
                <div>
                  <label className="tg-field-label" htmlFor="auth-birthdate">
                    Birthday (optional, unlocks birthday dessert/discount)
                  </label>
                  <input
                    id="auth-birthdate"
                    name="birthDate"
                    type="date"
                    value={birthDateInput}
                    onChange={(e) => setBirthDateInput(e.target.value)}
                    style={{ width: "100%", padding: "10px 12px" }}
                  />
                </div>
              </>
            )}
            {authError && (
              <div
                style={{
                  padding: "8px 12px",
                  borderRadius: 8,
                  background: "var(--danger-soft)",
                  border: "1px solid rgba(244, 63, 94, 0.35)",
                  color: "#fda4af",
                  fontSize: 13,
                }}
              >
                {authError}
              </div>
            )}
            <button
              type="submit"
              className="tg-btn-primary"
              style={{ padding: "12px 16px", marginTop: 4, fontSize: 14 }}
            >
              {authMode === "login" ? "Log In" : "Create Account"}
            </button>
          </form>
        </div>
      </main>
    );
  }

  const cartItemCount = cart?.items.reduce((sum, i) => sum + i.quantity, 0) ?? 0;
  const isGenerating = status === "streaming" || status === "submitted";

  return (
    <div className="tg-shell">
      {/* Left: Chat with Genie */}
      <section className="tg-chat-pane">
        <header
          style={{
            padding: "14px 20px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            background: "var(--bg-surface)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <UtensilsCrossed size={18} color="#fb923c" />
              <strong style={{ fontSize: 17, letterSpacing: "-0.01em" }}>Twiggy Genie</strong>
            </div>
            <span className="tg-badge">
              <MapPin size={12} /> {user.city}
            </span>
            <span className="tg-badge tg-badge-accent">{user.diet.toUpperCase()}</span>
            {user.allergens.length > 0 && (
              <span className="tg-badge tg-badge-danger">
                <ShieldAlert size={12} /> No {user.allergens.join(", ")}
              </span>
            )}
          </div>

          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="tg-btn-secondary"
              onClick={() => setActiveTab("profile")}
              style={{
                padding: "6px 12px",
                fontSize: 13,
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
              }}
            >
              <UserCog size={14} /> Profile
            </button>
            <button
              type="button"
              className="tg-btn-secondary"
              onClick={handleLogout}
              style={{
                padding: "6px 12px",
                fontSize: 13,
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                color: "var(--text-secondary)",
              }}
            >
              <LogOut size={14} /> Log out
            </button>
          </div>
        </header>

        <div
          style={{
            flex: 1,
            overflowY: "auto",
            padding: 20,
            display: "flex",
            flexDirection: "column",
            gap: 14,
          }}
        >
          {messages.length === 0 && (
            <div style={{ maxWidth: 560, margin: "44px auto 0", textAlign: "center" }}>
              <div
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 14,
                  background: "var(--accent-soft)",
                  border: "1px solid rgba(249, 115, 22, 0.35)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "#fb923c",
                  marginBottom: 14,
                }}
              >
                <Sparkles size={22} />
              </div>
              <h2 style={{ margin: "0 0 8px", fontSize: 20, fontWeight: 600 }}>
                What are you craving, {user.name.split(" ")[0]}?
              </h2>
              <p style={{ margin: "0 0 20px", color: "var(--text-muted)", fontSize: 14 }}>
                Genie enforces your {user.diet.toUpperCase()} diet and allergen filters in code before any dish reaches your cart.
              </p>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                  gap: 10,
                }}
              >
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="tg-chip"
                    disabled={isGenerating}
                    onClick={() => {
                      if (isGenerating) return;
                      void sendMessage({ text: prompt });
                    }}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => {
            const isUser = m.role === "user";
            return (
              <div
                key={m.id}
                style={{
                  alignSelf: isUser ? "flex-end" : "flex-start",
                  maxWidth: "82%",
                  background: isUser ? "#c2410c" : "var(--bg-surface)",
                  border: isUser ? "1px solid #ea580c" : "1px solid var(--border-subtle)",
                  padding: "12px 15px",
                  borderRadius: isUser ? "14px 14px 4px 14px" : "14px 14px 14px 4px",
                  boxShadow: "0 4px 14px rgba(0, 0, 0, 0.2)",
                }}
              >
                {m.parts.map((part, idx) => {
                  if (part.type === "text") {
                    return (
                      <div
                        key={idx}
                        style={{
                          whiteSpace: "pre-wrap",
                          lineHeight: 1.55,
                          fontSize: 14,
                          color: isUser ? "#ffffff" : "var(--text-primary)",
                        }}
                      >
                        {isUser ? part.text : sanitizeToolDisplayText(part.text)}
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
                    const stateStr = String(anyPart.state ?? "done");
                    return (
                      <details
                        key={idx}
                        style={{
                          marginTop: 8,
                          marginBottom: 4,
                          background: "var(--bg-canvas)",
                          border: "1px solid var(--border-subtle)",
                          borderRadius: 8,
                          padding: "7px 10px",
                          fontSize: 12,
                        }}
                      >
                        <summary
                          style={{
                            cursor: "pointer",
                            color: "#fdba74",
                            fontWeight: 600,
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                          }}
                        >
                          <Wrench size={12} /> {toolName}
                          <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>
                            ({stateStr})
                          </span>
                        </summary>
                        <pre
                          style={{
                            overflowX: "auto",
                            margin: "8px 0 0",
                            color: "var(--text-secondary)",
                            fontSize: 11,
                            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                          }}
                        >
                          {JSON.stringify(
                            sanitizeToolTraceValue({ input: anyPart.input, output: anyPart.output }),
                            null,
                            2
                          )}
                        </pre>
                      </details>
                    );
                  }
                  return null;
                })}
                {!isUser &&
                  !isGenerating &&
                  !m.parts.some(
                    (p) => p.type === "text" && p.text.trim().length > 0
                  ) && (
                    <div style={{ marginTop: 8, fontSize: 13, color: "var(--text-muted)" }}>
                      Genie completed the tool checks above without a text summary. Try asking a more specific follow-up.
                    </div>
                  )}
              </div>
            );
          })}

          {isGenerating && (
            <div
              style={{
                alignSelf: "flex-start",
                padding: "8px 12px",
                borderRadius: 10,
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-muted)",
                fontSize: 13,
              }}
            >
              Genie is thinking...
            </div>
          )}

          {readbackBanner && (
            <div
              style={{
                padding: "10px 14px",
                borderRadius: 8,
                background: "rgba(56, 189, 248, 0.12)",
                border: "1px solid rgba(56, 189, 248, 0.35)",
                color: "#bae6fd",
                fontSize: 13,
              }}
            >
              Readback: {readbackBanner}
            </div>
          )}

          {voiceError && (
            <div
              style={{
                padding: "8px 12px",
                borderRadius: 8,
                background: "var(--warning-soft)",
                border: "1px solid rgba(251, 191, 36, 0.35)",
                color: "#fde68a",
                fontSize: 12,
              }}
            >
              {voiceError}
            </div>
          )}

          {chatError && (
            <div
              style={{
                padding: "10px 14px",
                borderRadius: 8,
                background: "var(--danger-soft)",
                border: "1px solid rgba(244, 63, 94, 0.35)",
                color: "#fda4af",
                fontSize: 13,
              }}
            >
              Error: {chatError.message}
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!inputText.trim() || isGenerating) return;
            const vm = lastVoiceMetaRef.current;
            const isFromVoice = vm !== null && vm.transcript === inputText.trim();
            sendWithMeta(
              inputText,
              isFromVoice ? "voice" : "typed",
              isFromVoice ? vm.confidence : undefined
            );
            lastVoiceMetaRef.current = null;
          }}
          style={{
            padding: "12px 18px",
            borderTop: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
            background: "var(--bg-surface)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12, color: "var(--text-muted)", flexWrap: "wrap" }}>
            <label htmlFor="voice-lang" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              Voice:
              <select
                id="voice-lang"
                name="voiceLang"
                value={voiceLang}
                onChange={(e) => setVoiceLang(e.target.value as VoiceLang)}
                style={{ fontSize: 12, padding: "2px 6px" }}
              >
                {VOICE_LANGS.map((l) => (
                  <option key={l} value={l}>
                    {l === "en-IN" ? "English (IN)" : "हिन्दी / Hinglish (hi-IN)"}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor="voice-auto-send" style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
              <input
                id="voice-auto-send"
                type="checkbox"
                checked={autoSendVoice}
                onChange={(e) => setAutoSendVoice(e.target.checked)}
              />
              Auto-send (no constraints)
            </label>
            <button
              type="button"
              onClick={toggleVoiceOutput}
              title={voiceOutputEnabled ? "Mute voice output" : "Enable voice output"}
              style={{
                background: "transparent",
                border: "1px solid var(--border-subtle)",
                color: voiceOutputEnabled ? "#38bdf8" : "var(--text-muted)",
                borderRadius: 6,
                padding: "2px 8px",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 12,
              }}
            >
              {voiceOutputEnabled ? <Volume2 size={13} /> : <VolumeX size={13} />}
              {voiceOutputEnabled ? "Speech On" : "Speech Off"}
            </button>
            <button
              type="button"
              onClick={() => speechCtrlRef.current?.stop()}
              title="Stop speaking"
              style={{
                background: "transparent",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-muted)",
                borderRadius: 6,
                padding: "2px 8px",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 12,
              }}
            >
              <Square size={11} /> Stop
            </button>
            {voiceState === "listening" && (
              <span style={{ color: "#fb7185", fontWeight: 600 }}>● Listening…</span>
            )}
          </div>
          <div style={{ display: "flex", gap: 10 }}>
          <button
            type="button"
            onClick={handleMicToggle}
            disabled={isGenerating}
            title={voiceState === "listening" ? "Stop listening" : "Push to talk"}
            style={{
              padding: "0 12px",
              borderRadius: 8,
              border:
                voiceState === "listening"
                  ? "1px solid #f43f5e"
                  : "1px solid var(--border-subtle)",
              background:
                voiceState === "listening" ? "rgba(244, 63, 94, 0.18)" : "var(--bg-canvas)",
              color: voiceState === "listening" ? "#fda4af" : "var(--text-primary)",
              cursor: isGenerating ? "not-allowed" : "pointer",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {voiceState === "listening" ? <MicOff size={16} /> : <Mic size={16} />}
          </button>
          <input
            id="chat-message"
            name="message"
            value={inputText}
            onChange={(e) => {
              setInputText(e.target.value);
              lastVoiceMetaRef.current = null;
            }}
            placeholder={
              voiceState === "listening"
                ? "Listening... speak now"
                : isGenerating
                  ? "Type your next message (wait for Genie to finish before sending)..."
                  : "Ask Genie what you'd like to eat..."
            }
            style={{ flex: 1, padding: "11px 14px", fontSize: 14 }}
          />
          <button
            type="button"
            className="tg-btn-confirm"
            disabled={isGenerating || !cart || cart.items.length === 0}
            onClick={() => {
              if (isGenerating) return;
              sendWithMeta("yes", "button");
            }}
            style={{
              padding: "0 14px",
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 13,
            }}
          >
            <CheckCircle2 size={15} /> Confirm
          </button>
          <button
            type="submit"
            className="tg-btn-primary"
            disabled={isGenerating || !inputText.trim()}
            style={{
              padding: "0 18px",
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 13,
            }}
          >
            <Send size={14} /> {isGenerating ? "Thinking..." : "Send"}
          </button>
          </div>
        </form>
      </section>

      {/* Right: Dedicated Sections (Current Items / History / Profile) */}
      <aside className="tg-sidebar">
        <nav className="tg-tab-bar" aria-label="Workspace sections">
          <button
            type="button"
            className={`tg-tab ${activeTab === "cart" ? "tg-tab-active" : ""}`}
            onClick={() => setActiveTab("cart")}
          >
            <ShoppingBag size={14} color={activeTab === "cart" ? "#fb923c" : undefined} />
            Cart ({cartItemCount})
          </button>
          <button
            type="button"
            className={`tg-tab ${activeTab === "history" ? "tg-tab-active" : ""}`}
            onClick={() => setActiveTab("history")}
          >
            <History size={14} color={activeTab === "history" ? "#10b981" : undefined} />
            History ({orders.length})
          </button>
          <button
            type="button"
            className={`tg-tab ${activeTab === "profile" ? "tg-tab-active" : ""}`}
            onClick={() => setActiveTab("profile")}
          >
            <UserCog size={14} color={activeTab === "profile" ? "#fb923c" : undefined} />
            Profile
          </button>
        </nav>

        {/* SECTION 1: CURRENT ITEMS (CART) */}
        {activeTab === "cart" && (
          <section aria-label="Current Items">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 12,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <ShoppingBag size={16} color="#fb923c" />
                <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>Current Items</h2>
              </div>
              {cart && cart.items.length > 0 && (
                <button
                  type="button"
                  className="tg-btn-secondary"
                  onClick={() => void handleClearCart()}
                  style={{
                    padding: "4px 9px",
                    fontSize: 11,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    color: "#fda4af",
                  }}
                >
                  <Trash2 size={12} /> Clear
                </button>
              )}
            </div>

            {!cart || cart.items.length === 0 ? (
              <div className="tg-card" style={{ color: "var(--text-muted)", fontSize: 13 }}>
                Your cart is empty. Ask Genie to add dishes from a restaurant in {user.city}.
              </div>
            ) : (
              <div className="tg-card">
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 12,
                  }}
                >
                  <strong style={{ fontSize: 14 }}>{cart.restaurant?.name}</strong>
                  <span className="tg-badge">
                    <Clock size={11} /> {cart.etaMinutes}m
                  </span>
                </div>

                <div style={{ display: "grid", gap: 10 }}>
                  {cart.items.map((item) => (
                    <div
                      key={item.dishId}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        fontSize: 13,
                      }}
                    >
                      <span style={{ color: "var(--text-secondary)" }}>{item.dishName}</span>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <button
                          type="button"
                          className="tg-btn-secondary"
                          aria-label={`Decrease ${item.dishName}`}
                          onClick={() => void handleCartDelta(item.dishId, -1)}
                          style={{ padding: 4, display: "inline-flex" }}
                        >
                          <Minus size={12} />
                        </button>
                        <span style={{ minWidth: 18, textAlign: "center", fontWeight: 600 }}>
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          className="tg-btn-secondary"
                          aria-label={`Increase ${item.dishName}`}
                          onClick={() => void handleCartDelta(item.dishId, 1)}
                          style={{ padding: 4, display: "inline-flex" }}
                        >
                          <Plus size={12} />
                        </button>
                        <span style={{ minWidth: 52, textAlign: "right", fontWeight: 500 }}>
                          ₹{item.lineTotalRupees}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                <div
                  style={{
                    borderTop: "1px solid var(--border-subtle)",
                    marginTop: 14,
                    paddingTop: 12,
                    display: "grid",
                    gap: 6,
                    fontSize: 13,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", color: "var(--text-muted)" }}>
                    <span>Subtotal</span>
                    <span>₹{(cart.subtotalPaise / 100).toFixed(2)}</span>
                  </div>
                  {(cart.discountPaise ?? 0) > 0 && (
                    <div style={{ display: "flex", justifyContent: "space-between", color: "#6ee7b7" }}>
                      <span>
                        {cart.discountType === "BIRTHDAY_PERCENT"
                          ? "Birthday Discount"
                          : "Delay Compensation (10%)"}
                      </span>
                      <span>-₹{((cart.discountPaise ?? 0) / 100).toFixed(2)}</span>
                    </div>
                  )}
                  {cart.birthdayGift && (
                    <div style={{ display: "flex", justifyContent: "space-between", color: "#6ee7b7" }}>
                      <span>Birthday Gift: {cart.birthdayGift.dishName}</span>
                      <span>FREE</span>
                    </div>
                  )}
                  {cart.promoMessage && (
                    <div
                      style={{
                        padding: "6px 9px",
                        borderRadius: 6,
                        background: "var(--success-soft)",
                        border: "1px solid rgba(16, 185, 129, 0.3)",
                        color: "#6ee7b7",
                        fontSize: 11,
                      }}
                    >
                      {cart.promoMessage}
                    </div>
                  )}
                  <div style={{ display: "flex", justifyContent: "space-between", color: "var(--text-muted)" }}>
                    <span>Delivery + 5% GST</span>
                    <span>₹{((cart.deliveryFeePaise + cart.taxPaise) / 100).toFixed(2)}</span>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: 15,
                      fontWeight: 700,
                      marginTop: 4,
                    }}
                  >
                    <span>Total</span>
                    <span style={{ color: "#fb923c" }}>₹{cart.totalRupees.toFixed(2)}</span>
                  </div>
                </div>
              </div>
            )}
          </section>
        )}

        {/* SECTION 2: ORDER HISTORY & FAVOURITES */}
        {activeTab === "history" && (
          <section aria-label="Order History" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {preferences && preferences.topDishes.length > 0 && (
              <div className="tg-card">
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
                  <Sparkles size={14} color="#fb923c" />
                  <strong style={{ fontSize: 13 }}>Your Usual Favourites</strong>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {preferences.topDishes.slice(0, 3).map((d) => (
                    <button
                      key={`${d.restaurantName}-${d.dishId}`}
                      type="button"
                      className="tg-chip"
                      style={{ fontSize: 12, padding: "5px 10px" }}
                      onClick={() =>
                        setInputText(`Order my usual: ${d.dishName} from ${d.restaurantName}`)
                      }
                    >
                      {d.dishName} ({d.totalQuantity}x)
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <PackageCheck size={16} color="#10b981" />
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>Order History</h2>
            </div>

            {orders.length === 0 ? (
              <div className="tg-card" style={{ color: "var(--text-muted)", fontSize: 13 }}>
                No orders placed yet.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {orders.map((o) => {
                  const isCancelled = o.status === "CANCELLED";
                  const isDelivered = o.status === "DELIVERED";
                  const activeIdx = ORDER_STEPS.indexOf(
                    o.status as (typeof ORDER_STEPS)[number]
                  );

                  return (
                    <div key={o.orderId} className="tg-card" style={{ fontSize: 13 }}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          marginBottom: 8,
                        }}
                      >
                        <span
                          style={{
                            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                            fontSize: 12,
                            color: "var(--text-secondary)",
                          }}
                        >
                          {o.orderId}
                        </span>
                        <span
                          className={`tg-badge ${
                            isCancelled
                              ? "tg-badge-danger"
                              : isDelivered
                                ? "tg-badge-success"
                                : "tg-badge-accent"
                          }`}
                        >
                          {o.status}
                        </span>
                      </div>

                      <div style={{ color: "var(--text-muted)", marginBottom: 10 }}>
                        <strong style={{ color: "var(--text-primary)" }}>
                          ₹{o.totalRupees.toFixed(2)}
                        </strong>{" "}
                        · ETA {o.etaMinutes}m
                      </div>

                      {!isCancelled && (
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "repeat(5, 1fr)",
                            gap: 4,
                            marginBottom: 8,
                          }}
                          title={o.status}
                        >
                          {ORDER_STEPS.map((step, i) => (
                            <div
                              key={step}
                              style={{
                                height: 4,
                                borderRadius: 999,
                                background:
                                  i <= activeIdx
                                    ? isDelivered
                                      ? "var(--success)"
                                      : "var(--accent-primary-hover)"
                                    : "var(--border-subtle)",
                              }}
                            />
                          ))}
                        </div>
                      )}

                      {o.deliveryMessage && (
                        <div
                          style={{
                            padding: "7px 10px",
                            borderRadius: 8,
                            background: "var(--success-soft)",
                            border: "1px solid rgba(16, 185, 129, 0.3)",
                            color: "#6ee7b7",
                            fontSize: 12,
                            marginTop: 6,
                          }}
                        >
                          {o.deliveryMessage}
                        </div>
                      )}

                      {(o.status === "PLACED" || o.status === "ACCEPTED") && (
                        <button
                          type="button"
                          onClick={() => void handleCancelOrder(o.orderId)}
                          style={{
                            marginTop: 10,
                            padding: "5px 10px",
                            borderRadius: 7,
                            border: "1px solid rgba(244, 63, 94, 0.45)",
                            background: "var(--danger-soft)",
                            color: "#fda4af",
                            fontSize: 12,
                            fontWeight: 600,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                          }}
                        >
                          <XCircle size={13} /> Cancel Order
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* SECTION 3: PROFILE UPDATION */}
        {activeTab === "profile" && (
          <section aria-label="Profile Settings">
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
              <UserCog size={16} color="#fb923c" />
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>Profile & Diet Settings</h2>
            </div>

            <form onSubmit={handleSaveProfile} className="tg-card" style={{ display: "grid", gap: 14 }}>
              <div>
                <label className="tg-field-label" htmlFor="profile-city">
                  Delivery City
                </label>
                <select
                  id="profile-city"
                  name="city"
                  value={city}
                  onChange={(e) => setCity(e.target.value as (typeof CITIES)[number])}
                  style={{ width: "100%", padding: "9px 10px", fontSize: 13 }}
                >
                  {CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="tg-field-label" htmlFor="profile-address">
                  Delivery Address
                </label>
                <input
                  id="profile-address"
                  name="addressLabel"
                  value={addressInput}
                  onChange={(e) => setAddressInput(e.target.value)}
                  placeholder="Delivery address"
                  style={{ width: "100%", padding: "9px 10px", fontSize: 13 }}
                />
              </div>

              <div>
                <label className="tg-field-label" htmlFor="profile-diet">
                  Dietary Preference
                </label>
                <select
                  id="profile-diet"
                  name="diet"
                  value={diet}
                  onChange={(e) => setDiet(e.target.value as (typeof DIETS)[number])}
                  style={{ width: "100%", padding: "9px 10px", fontSize: 13 }}
                >
                  {DIETS.map((d) => (
                    <option key={d} value={d}>
                      {d.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="tg-field-label" htmlFor="profile-allergens">
                  Excluded Allergens (comma-separated)
                </label>
                <input
                  id="profile-allergens"
                  name="allergens"
                  placeholder="e.g. peanut, dairy, gluten"
                  value={allergensInput}
                  onChange={(e) => setAllergensInput(e.target.value)}
                  style={{ width: "100%", padding: "9px 10px", fontSize: 13 }}
                />
              </div>

              <div>
                <label className="tg-field-label" htmlFor="profile-budget">
                  Default Budget (₹)
                </label>
                <input
                  id="profile-budget"
                  name="budget"
                  type="number"
                  placeholder="e.g. 500"
                  value={budgetInput}
                  onChange={(e) => setBudgetInput(e.target.value)}
                  style={{ width: "100%", padding: "9px 10px", fontSize: 13 }}
                />
              </div>

              <div>
                <label className="tg-field-label" htmlFor="profile-birthdate">
                  Birthday {user.birthDate ? "(locked once set)" : "(can only be set once)"}
                </label>
                <input
                  id="profile-birthdate"
                  name="birthDate"
                  type="date"
                  value={birthDateInput}
                  disabled={Boolean(user.birthDate)}
                  onChange={(e) => setBirthDateInput(e.target.value)}
                  style={{
                    width: "100%",
                    padding: "9px 10px",
                    fontSize: 13,
                    opacity: user.birthDate ? 0.65 : 1,
                  }}
                />
              </div>

              <div
                style={{
                  padding: "8px 10px",
                  borderRadius: 8,
                  background: "var(--bg-canvas)",
                  border: "1px solid var(--border-subtle)",
                  fontSize: 12,
                  color: "var(--text-muted)",
                }}
              >
                Delay streak: <strong style={{ color: "var(--text-primary)" }}>{user.consecutiveDelayedOrders}/3</strong> consecutive delayed orders ({user.totalDelayedMinutes}m total delay)
              </div>

              {profileSavedMsg && (
                <div
                  style={{
                    padding: "7px 10px",
                    borderRadius: 8,
                    background: "var(--success-soft)",
                    border: "1px solid rgba(16, 185, 129, 0.3)",
                    color: "#6ee7b7",
                    fontSize: 12,
                  }}
                >
                  {profileSavedMsg}
                </div>
              )}

              <button type="submit" className="tg-btn-primary" style={{ padding: "10px 14px", fontSize: 13 }}>
                Save Changes
              </button>
            </form>
          </section>
        )}
      </aside>
    </div>
  );
}
