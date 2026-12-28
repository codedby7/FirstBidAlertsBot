import { Hono } from "hono";
import type { AppEnv } from "../env";
import { SERVICE_NAME } from "../utils/constants";

export const healthRoute = new Hono<AppEnv>();

healthRoute.get("/", (c) => c.json({ status: "ok", service: SERVICE_NAME }));
healthRoute.get("/health", (c) =>
  c.json({ status: "ok", service: SERVICE_NAME, timestamp: new Date().toISOString() }),
);
