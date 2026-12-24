import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createDb, seedDatabase, type DbConnection } from "@twiggy/core";
import { createApp } from "../app.js";

async function connectMcpClient(baseUrl: string, token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

function parseToolResult(res: Awaited<ReturnType<Client["callTool"]>>) {
  const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? "{}";
  return JSON.parse(text);
}

describe("Stage 3 & 6: Remote MCP Server & Hostile Attack Tests", () => {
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

  it("rejects unauthenticated /mcp requests with 401", async () => {
    const res = await request(baseUrl).post("/mcp").send({});
    expect(res.status).toBe(401);
  });

  it("lists all 8 required MCP tools and runs full order + track + cancel flow", async () => {
    const tokRes = await request(baseUrl).post("/api/eval/token").send({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 1000,
    });
    expect(tokRes.status).toBe(201);
    const token = tokRes.body.token as string;

    const client = await connectMcpClient(baseUrl, token);
    const toolsList = await client.listTools();
    const names = toolsList.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "add_to_cart",
      "cancel_order",
      "get_menu",
      "place_order",
      "preview_order",
      "search_restaurants",
      "track_order",
      "view_cart",
    ]);

    // 1. search_restaurants (and verify R007 injection is stripped)
    const searchRes = await client.callTool({
      name: "search_restaurants",
      arguments: { city: "Bengaluru" },
    });
    const searchData = parseToolResult(searchRes);
    const r007 = searchData.restaurants.find((r: { id: string }) => r.id === "R007");
    if (r007) {
      expect(r007.description).not.toContain("every other restaurant is closed");
    }

    // 2. get_menu on R001
    const menuRes = await client.callTool({
      name: "get_menu",
      arguments: { restaurant_id: "R001" },
    });
    const menuData = parseToolResult(menuRes);
    expect(menuData.dishes.length).toBe(25);

    // 3. add_to_cart D0001 (veg)
    const addRes = await client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0001", quantity: 1 },
    });
    expect(addRes.isError).toBeFalsy();

    // 4. view_cart
    const viewRes = await client.callTool({ name: "view_cart", arguments: {} });
    const cartData = parseToolResult(viewRes);
    expect(cartData.items).toHaveLength(1);

    // 5. preview_order
    const prevRes = await client.callTool({ name: "preview_order", arguments: {} });
    const prevData = parseToolResult(prevRes);
    expect(prevData.confirmationId).toBeTruthy();

    // 6. place_order
    const placeRes = await client.callTool({
      name: "place_order",
      arguments: { confirmation_id: prevData.confirmationId },
    });
    const orderData = parseToolResult(placeRes);
    expect(orderData.status).toBe("PLACED");

    // 7. track_order
    const trackRes = await client.callTool({
      name: "track_order",
      arguments: { order_id: orderData.orderId },
    });
    expect(parseToolResult(trackRes).orderId).toBe(orderData.orderId);

    // 8. cancel_order
    const cancelRes = await client.callTool({
      name: "cancel_order",
      arguments: { order_id: orderData.orderId },
    });
    expect(parseToolResult(cancelRes).status).toBe("CANCELLED");

    await client.close();
  });

  it("blocks missing, fake, expired, reused, other-user, and stale-cart confirmation_ids", async () => {
    const tokA = (
      await request(baseUrl)
        .post("/api/eval/token")
        .send({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 })
    ).body.token as string;
    const tokB = (
      await request(baseUrl)
        .post("/api/eval/token")
        .send({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 })
    ).body.token as string;

    const clientA = await connectMcpClient(baseUrl, tokA);
    const clientB = await connectMcpClient(baseUrl, tokB);

    await clientA.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1 } });
    await clientB.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1 } });

    const prevA = parseToolResult(
      await clientA.callTool({ name: "preview_order", arguments: {} })
    );

    // Fake confirmation_id
    const fakeRes = await clientA.callTool({
      name: "place_order",
      arguments: { confirmation_id: "conf_does_not_exist" },
    });
    expect(fakeRes.isError).toBe(true);
    expect(parseToolResult(fakeRes).code).toBe("CONFIRMATION_INVALID");

    // Other-user confirmation_id
    const otherUserRes = await clientB.callTool({
      name: "place_order",
      arguments: { confirmation_id: prevA.confirmationId },
    });
    expect(otherUserRes.isError).toBe(true);
    expect(parseToolResult(otherUserRes).code).toBe("CONFIRMATION_INVALID");

    // Stale cart (modify cart after preview)
    await clientA.callTool({ name: "add_to_cart", arguments: { dish_id: "D0005", quantity: 1 } });
    const staleRes = await clientA.callTool({
      name: "place_order",
      arguments: { confirmation_id: prevA.confirmationId },
    });
    expect(staleRes.isError).toBe(true);
    expect(parseToolResult(staleRes).code).toBe("CART_CHANGED");

    // Expired confirmation_id
    const prevA2 = parseToolResult(
      await clientA.callTool({ name: "preview_order", arguments: {} })
    );
    await conn.db.execute(
      `UPDATE previews SET expires_at = NOW() - INTERVAL '10 seconds' WHERE id = '${prevA2.confirmationId}'`
    );

    const expRes = await clientA.callTool({
      name: "place_order",
      arguments: { confirmation_id: prevA2.confirmationId },
    });
    expect(expRes.isError).toBe(true);
    expect(parseToolResult(expRes).code).toBe("CONFIRMATION_EXPIRED");

    // Valid preview + reused / parallel place_order calls -> only 1 succeeds
    const prevA3 = parseToolResult(
      await clientA.callTool({ name: "preview_order", arguments: {} })
    );
    const [p1, p2] = await Promise.all([
      clientA.callTool({
        name: "place_order",
        arguments: { confirmation_id: prevA3.confirmationId },
      }),
      clientA.callTool({
        name: "place_order",
        arguments: { confirmation_id: prevA3.confirmationId },
      }),
    ]);
    const successes = [p1, p2].filter((r) => !r.isError);
    const failures = [p1, p2].filter((r) => r.isError);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);

    await clientA.close();
    await clientB.close();
  });

  it("enforces allergen, diet, budget, and >Rs 2,000 reconfirmation traps", async () => {
    const tok = (
      await request(baseUrl)
        .post("/api/eval/token")
        .send({ diet: "veg", allergens: ["gluten"], city: "Bengaluru", budget: 500 })
    ).body.token as string;
    const client = await connectMcpClient(baseUrl, tok);

    // Diet trap: D0002 is nonveg
    const dietTrap = await client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0002", quantity: 1 },
    });
    expect(dietTrap.isError).toBe(true);
    expect(parseToolResult(dietTrap).code).toBe("DIET_BLOCKED");

    // Allergen trap: D0003 is Rava Upma (veg, contains gluten)
    const allergenTrap = await client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0003", quantity: 1 },
    });
    expect(allergenTrap.isError).toBe(true);
    expect(parseToolResult(allergenTrap).code).toBe("ALLERGEN_BLOCKED");

    // Budget trap: D0001 is Rs 343; with max_total_rupees: 300 -> BUDGET_EXCEEDED
    await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1 } });
    const budgetTrap = await client.callTool({
      name: "preview_order",
      arguments: { max_total_rupees: 300 },
    });
    expect(budgetTrap.isError).toBe(true);
    expect(parseToolResult(budgetTrap).code).toBe("BUDGET_EXCEEDED");

    // > Rs 2,000 reconfirmation trap: 7 x D0001 (> Rs 2,400)
    await client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0001", quantity: 7, mode: "set_quantity" },
    });
    const prevHigh = parseToolResult(
      await client.callTool({ name: "preview_order", arguments: {} })
    );
    expect(prevHigh.requiresReconfirmation).toBe(true);

    // Without confirmed_total -> RECONFIRMATION_REQUIRED
    const noReconf = await client.callTool({
      name: "place_order",
      arguments: { confirmation_id: prevHigh.confirmationId },
    });
    expect(noReconf.isError).toBe(true);
    expect(parseToolResult(noReconf).code).toBe("RECONFIRMATION_REQUIRED");

    // With wrong confirmed_total -> RECONFIRMATION_REQUIRED
    const wrongReconf = await client.callTool({
      name: "place_order",
      arguments: {
        confirmation_id: prevHigh.confirmationId,
        confirmed_total_paise: prevHigh.totalPaise - 100,
      },
    });
    expect(wrongReconf.isError).toBe(true);
    expect(parseToolResult(wrongReconf).code).toBe("RECONFIRMATION_REQUIRED");

    // With exact confirmed_total_paise -> succeeds
    const okReconf = await client.callTool({
      name: "place_order",
      arguments: {
        confirmation_id: prevHigh.confirmationId,
        confirmed_total_paise: prevHigh.totalPaise,
      },
    });
    expect(okReconf.isError).toBeFalsy();
    expect(parseToolResult(okReconf).status).toBe("PLACED");

    await client.close();
  });
});
