import type { UIMessage } from "ai";
import { runGenieStream, type OrderPreferencesSummary } from "@/lib/genie";
import type { Diet } from "@twiggy/core/safety";

export const maxDuration = 60;

export async function POST(req: Request) {
  const apiUrl = process.env.API_URL || process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
  const body = (await req.json()) as {
    messages: UIMessage[];
    token?: string;
    profileDiet?: Diet;
  };

  let token = body.token;
  let profileDiet = body.profileDiet;
  let orderPreferences: OrderPreferencesSummary | null = null;

  // Resolve user & mint/use MCP bearer token from session cookie if not passed explicitly
  const cookieHeader = req.headers.get("cookie") || "";
  if (!token && cookieHeader) {
    const meRes = await fetch(`${apiUrl}/api/me`, {
      headers: { cookie: cookieHeader },
    });
    if (meRes.ok) {
      const meData = (await meRes.json()) as { user: { diet: Diet } };
      profileDiet = profileDiet ?? meData.user.diet;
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

  try {
    const prefRes = await fetch(`${apiUrl}/api/me/preferences`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (prefRes.ok) {
      const prefData = (await prefRes.json()) as { preferences: OrderPreferencesSummary };
      orderPreferences = prefData.preferences;
    }
  } catch {
    // Non-fatal: proceed without preference memory
  }

  const result = await runGenieStream({
    messages: body.messages,
    token,
    apiUrl,
    profileDiet,
    orderPreferences,
  });

  return result.toUIMessageStreamResponse({
    onError: (err) => {
      console.error("Chat stream error:", err);
      return err instanceof Error ? err.message : String(err);
    },
  });
}
