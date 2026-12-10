import express, { NextFunction, Request, Response } from "express";
import swaggerUi from "swagger-ui-express";
import { openapi } from "./docs/swagger";
import { handleDecide } from "./services/event.service";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  // Read the body as text ourselves so a bad body becomes MALFORMED_JSON, not an HTML error.
  app.use(express.text({ type: () => true, limit: "1mb" }));

  app.get("/health", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  app.post("/decide", async (req: Request, res: Response) => {
    let body: unknown;
    try {
      body = JSON.parse(typeof req.body === "string" ? req.body : "");
    } catch {
      return res.status(400).json({ error: "MALFORMED_JSON" });
    }
    const result = await handleDecide(body);
    res.status(result.status).json(result.body);
  });

  app.use("/docs", swaggerUi.serve, swaggerUi.setup(openapi));
  app.get("/openapi.json", (_req, res) => res.json(openapi));

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.type === "entity.too.large" || err?.type === "entity.parse.failed") return res.status(400).json({ error: "MALFORMED_JSON" });
    console.error(err);
    res.status(500).json({ error: "INTERNAL" });
  });
  return app;
}
