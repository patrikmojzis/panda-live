import fastifyCors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import Fastify from "fastify";
import {auth} from "./auth.js";
import {env} from "./env.js";
import {toWebHeaders} from "./http.js";
import {liveRoutes} from "./routes/live.js";

const server = Fastify({
  logger: true,
  bodyLimit: 1024 * 1024,
});

server.addHook("onSend", async (_request, reply) => {
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Referrer-Policy", "no-referrer");
});

await server.register(fastifyCors, {
  origin: [env.WEB_ORIGIN],
  credentials: true,
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
});

await server.register(rateLimit, {
  max: 120,
  timeWindow: "1 minute",
});

await server.register(websocket);

server.get("/health", async () => ({ok: true}));

server.route({
  method: ["GET", "POST"],
  url: "/api/auth/*",
  async handler(request, reply) {
    const url = new URL(request.url, env.BETTER_AUTH_URL);
    const body = request.body ? JSON.stringify(request.body) : undefined;
    const response = await auth.handler(
      new Request(url.toString(), {
        method: request.method,
        headers: toWebHeaders(request),
        body,
      }),
    );

    reply.status(response.status);
    response.headers.forEach((value, key) => reply.header(key, value));
    reply.send(response.body ? await response.text() : null);
  },
});

await server.register(liveRoutes);

await server.listen({port: env.PORT, host: "0.0.0.0"});
