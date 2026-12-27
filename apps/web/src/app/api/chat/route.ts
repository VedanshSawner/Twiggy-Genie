import type { UIMessage } from "ai";
import {
  fetchCityWeather,
  getTimeOfDayContext,
  runGenieStream,
  type AmbientContext,
  type OrderPreferencesSummary,
  type VoiceGateMeta,
} from "@/lib/genie";
import type { Diet } from "@twiggy/core/safety";

export const maxDuration = 60;

export async function POST(req: Request) {
  const apiUrl = process.env.API_URL || process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
  const body = (await req.json()) as {
    messages: UIMessage[];
    token?: string;
    profileDiet?: Diet;
    voiceMeta?: VoiceGateMeta;
  };

  let token = body.token;
  let profileDiet = body.profileDiet;
  let profileAllergens: string[] = [];
  let userLat: number | undefined;
  let userLng: number | undefined;
  let orderPreferences: OrderPreferencesSummary | null = null;

  // Resolve user & mint/use MCP bearer token from session cookie if not passed explicitly
  const cookieHeader = req.headers.get("cookie") || "";
  if (!token && cookieHeader) {
    const meRes = await fetch(`${apiUrl}/api/me`, {
      headers: { cookie: cookieHeader },
    });
    if (meRes.ok) {
      const meData = (await meRes.json()) as {
        user: { diet: Diet; allergens?: string[]; lat?: number; lng?: number };
      };
      profileDiet = profileDiet ?? meData.user.diet;
      profileAllergens = Array.isArray(meData.user.allergens) ? meData.user.allergens : [];
      userLat = meData.user.lat;
      userLng = meData.user.lng;
      const tokRes = await fetch(`${apiUrl}/api/me/token`, {
        method: "POST",
        headers: { cookie: cookieHeader },
      });
      if (tokRes.ok) {
        const tokData = (await tokRes.json()) as { token: string };
        token = tokData.token;
      }
    }
  }

  if (!token) {
    return new Response(
      JSON.stringify({ code: "UNAUTHORIZED", message: "Please log in first." }),
      { status: 401, headers: { "Content-Type": "application/json" } }
    );
  }

  if (userLat === undefined || userLng === undefined || profileAllergens.length === 0) {
    try {
      const meRes = await fetch(`${apiUrl}/api/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (meRes.ok) {
        const meData = (await meRes.json()) as {
          user: { diet?: Diet; allergens?: string[]; lat?: number; lng?: number };
        };
        profileDiet = profileDiet ?? meData.user.diet;
        if (Array.isArray(meData.user.allergens)) {
          profileAllergens = meData.user.allergens;
        }
        userLat = meData.user.lat;
        userLng = meData.user.lng;
      }
    } catch {
      // Non-fatal
    }
  }

  const timeCtx = getTimeOfDayContext();
  const [prefResult, weatherResult] = await Promise.all([
    fetch(`${apiUrl}/api/me/preferences`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async (r) =>
        r.ok ? ((await r.json()) as { preferences: OrderPreferencesSummary }).preferences : null
      )
      .catch(() => null),
    userLat !== undefined && userLng !== undefined
      ? fetchCityWeather(userLat, userLng)
      : Promise.resolve(null),
  ]);

  orderPreferences = prefResult;
  const ambientContext: AmbientContext = {
    ...timeCtx,
    ...(weatherResult ?? {}),
  };

  const result = await runGenieStream({
    messages: body.messages,
    token,
    apiUrl,
    profileDiet,
    profileAllergens,
    orderPreferences,
    ambientContext,
    voiceMeta: body.voiceMeta,
  });

  return result.toUIMessageStreamResponse({
    onError: (err) => {
      console.error("Chat stream error:", err);
      return err instanceof Error ? err.message : String(err);
    },
  });
}
