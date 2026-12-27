import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, seedDatabase, type DbConnection } from "@twiggy/core";
import { createApp } from "../../../server/src/app.js";
import {
  buildGatedToolset,
  buildGenieSystemPrompt,
  connectUserMcp,
  describeWeatherForFood,
  evaluateOrderingGate,
  extractSessionConstraints,
  getTimeOfDayContext,
} from "../lib/genie.js";
import type { UIMessage } from "ai";

function userMsg(id: string, text: string): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

function previewAssistantMsg(
  id: string,
  confirmationId: string,
  totalPaise: number,
  requiresReconfirmation = false
): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [
      {
        type: "tool-preview_order",
        toolCallId: `tc_${id}`,
        state: "output-available",
        input: {},
        output: {
          structuredContent: {
            confirmationId,
            totalPaise,
            requiresReconfirmation,
          },
        },
      } as unknown as UIMessage["parts"][number],
    ],
  };
}

describe("Stage 4: Genie Host-Code Ordering Gate & Constraint Injection", () => {
  let conn: DbConnection;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    conn = await createDb("memory://");
    await seedDatabase(conn.db);
    const app = createApp(conn.db);
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await conn.close();
  });

  it("extracts session constraints (allergens, diet, budget, ETA) from chat", () => {
    const c = extractSessionConstraints(
      ["something spicy under Rs 300 in 30 minutes, no peanuts, I'm vegetarian"],
      "nonveg"
    );
    expect(c.diet).toBe("veg");
    expect(c.excludedAllergens).toEqual(["peanut"]);
    expect(c.maxTotalRupees).toBe(300);
    expect(c.maxEtaMinutes).toBe(30);
  });

  it("blocks place_order when no preview_order happened in a prior turn", () => {
    const gate = evaluateOrderingGate([userMsg("1", "yes, place the order now")]);
    expect(gate.canPlaceOrder).toBe(false);
  });

  it("blocks place_order on edit replies like 'yes but make it two'", () => {
    const gate = evaluateOrderingGate([
      userMsg("1", "order masala dosa"),
      previewAssistantMsg("2", "conf_123", 39015, false),
      userMsg("3", "yes but make it two"),
    ]);
    expect(gate.canPlaceOrder).toBe(false);
  });

  it("unlocks place_order after preview_order + pure confirmation in a later turn", () => {
    const gate = evaluateOrderingGate([
      userMsg("1", "order masala dosa"),
      previewAssistantMsg("2", "conf_123", 39015, false),
      userMsg("3", "yes"),
    ]);
    expect(gate.canPlaceOrder).toBe(true);
    expect(gate.pendingConfirmationId).toBe("conf_123");
  });

  it("requires a second explicit confirmation when total > Rs 2,000", () => {
    const firstConfirm = evaluateOrderingGate([
      userMsg("1", "order 10 biryanis"),
      previewAssistantMsg("2", "conf_high", 250000, true),
      userMsg("3", "yes"),
    ]);
    expect(firstConfirm.canPlaceOrder).toBe(false);
    expect(firstConfirm.requiresReconfirmation).toBe(true);

    const secondConfirm = evaluateOrderingGate([
      userMsg("1", "order 10 biryanis"),
      previewAssistantMsg("2", "conf_high", 250000, true),
      userMsg("3", "yes"),
      { id: "4", role: "assistant", parts: [{ type: "text", text: "Total is ₹2,500. Confirm again?" }] },
      userMsg("5", "confirm"),
    ]);
    expect(secondConfirm.canPlaceOrder).toBe(true);
    expect(secondConfirm.pendingTotalPaise).toBe(250000);
  });

  it("host-code tool wrapper removes place_order when gate is closed and injects constraints on add_to_cart", async () => {
    const tokRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        diet: "nonveg",
        allergens: [],
        city: "Bengaluru",
        budget: 500,
      }),
    });
    const tokBody = (await tokRes.json()) as { token: string };
    const token = tokBody.token;
    const mcpClient = await connectUserMcp(baseUrl, token);
    try {
      const mcpTools = await mcpClient.tools();
      const constraints = extractSessionConstraints(["no gluten, I'm vegetarian"], "nonveg");
      const closedGate = evaluateOrderingGate([userMsg("1", "order something")]);

      const gatedTools = buildGatedToolset(mcpTools, constraints, closedGate);
      // Mocked model trying to skip confirmation: place_order is not even in the toolset
      expect(gatedTools.place_order).toBeUndefined();

      // Mocked model trying to add unsafe dish D0003 (Rava Upma, contains gluten)
      // Host code injects excluded_allergens: ["gluten"], so MCP server blocks it
      const addRes = (await gatedTools.add_to_cart!.execute!(
        { dish_id: "D0003", quantity: 1 },
        { toolCallId: "t1", messages: [], context: {} }
      )) as { isError?: boolean; content: Array<{ text: string }> };
      expect(addRes.isError).toBe(true);
      expect(JSON.parse(addRes.content[0]!.text).code).toBe("ALLERGEN_BLOCKED");
    } finally {
      await mcpClient.close();
    }
  });

  it("computes time-of-day and weather suggestions and injects them into Genie prompt", () => {
    const morning = getTimeOfDayContext(new Date("2026-12-26T03:00:00Z")); // 08:30 IST
    expect(morning.mealPeriod).toBe("Breakfast");

    const lateNight = getTimeOfDayContext(new Date("2026-12-26T18:30:00Z")); // 00:00 IST
    expect(lateNight.mealPeriod).toBe("Late Night");

    const rainy = describeWeatherForFood(61, 22);
    expect(rainy.weatherLabel).toBe("Rainy");

    const prompt = buildGenieSystemPrompt(
      { excludedAllergens: [] },
      { canPlaceOrder: false },
      null,
      { ...morning, ...rainy, temperatureC: 22 }
    );
    expect(prompt).toContain("Breakfast");
    expect(prompt).toContain("22°C, Rainy");
  });
});
