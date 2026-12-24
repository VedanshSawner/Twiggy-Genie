import { createDb, seedDatabase } from "@twiggy/core";
import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 4000);
const conn = await createDb();

const seeded = await seedDatabase(conn.db);
console.log(
  `Seeded ${seeded.restaurantsCount} restaurants and ${seeded.dishesCount} dishes.`
);

const app = createApp(conn.db);
app.listen(port, () => {
  console.log(`Twiggy Genie server listening on http://localhost:${port}`);
});
