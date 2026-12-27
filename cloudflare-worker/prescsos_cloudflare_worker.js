/**
 * prescsos_cloudflare_worker.js — Proxy Seguro e Gratuito para PrescSOS (PrescIA + ECG-IA)
 *
 * Publicado via Wrangler CLI em cloudflare-worker/ (Plano Gratuito — até 100.000 req/dia):
 * - Secret: GEMINI_API_KEY (gravado com `wrangler secret put GEMINI_API_KEY`, nunca no Git)
 * - Var:    ALLOWED_ORIGIN = https://riclaudares-spec.github.io
 */

const FALLBACK_MODELS = [
  "gemini-2.5-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
];
const DAILY_LIMIT_PER_IP = 25;

// Contador leve por IP (reinicia a cada reciclagem do isolate / dia UTC)
const ipUsage = new Map();

function getCorsHeaders(origin, allowedOrigin) {
  let allow = "*";
  const configured = (allowedOrigin || "").trim();
  const isLocal =
    origin &&
    (origin.startsWith("http://localhost") || origin.startsWith("http://127.0.0.1"));
  if (configured) {
    allow = origin === configured || isLocal ? origin : configured;
  } else if (origin && (origin.endsWith(".github.io") || isLocal)) {
    allow = origin;
  }
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

function checkRateLimit(ip) {
  const day = new Date().toISOString().slice(0, 10);
  const key = `${day}:${ip || "anon"}`;
  const count = ipUsage.get(key) || 0;
  if (count >= DAILY_LIMIT_PER_IP) return false;
  ipUsage.set(key, count + 1);
  return true;
}

function adaptPayloadForModel(payload, model) {
  if (!payload || typeof payload !== "object") return payload;
  // Modelos Gemini 3.5+ rejeitam thinkingBudget (parâmetro do 2.5); adaptamos mantendo baixa latência
  if (/^gemini-3\.[5-9]/.test(model) && payload.generationConfig && payload.generationConfig.thinkingConfig) {
    const cloned = JSON.parse(JSON.stringify(payload));
    delete cloned.generationConfig.thinkingConfig;
    return cloned;
  }
  return payload;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const cors = getCorsHeaders(origin, env.ALLOWED_ORIGIN || "");

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    if (request.method !== "POST") {
      return new Response(JSON.stringify({ error: "Use POST." }), {
        status: 405,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    if (!env.GEMINI_API_KEY) {
      return new Response(JSON.stringify({ error: "Chave GEMINI_API_KEY não configurada no servidor." }), {
        status: 500,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
    if (!checkRateLimit(clientIp)) {
      return new Response(
        JSON.stringify({
          error: "Limite diário compartilhado atingido neste aparelho. Ative seu código pessoal gratuito nas configurações da IA ou use o modo offline.",
        }),
        { status: 429, headers: { ...cors, "Content-Type": "application/json" } }
      );
    }

    let reqBody;
    try {
      reqBody = await request.json();
    } catch {
      return new Response(JSON.stringify({ error: "JSON inválido." }), {
        status: 400,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    const requestedModel = (reqBody && reqBody.model) || FALLBACK_MODELS[0];
    const payload = (reqBody && reqBody.payload) || reqBody;
    const modelsToTry = [requestedModel, ...FALLBACK_MODELS.filter((m) => m !== requestedModel)];

    let lastStatus = 502;
    let lastText = "Falha temporária no serviço de IA.";

    for (const model of modelsToTry) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
      const modelPayload = adaptPayloadForModel(payload, model);
      try {
        const resp = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(modelPayload),
          signal: AbortSignal.timeout(20000),
        });
        if (resp.ok) {
          const data = await resp.text();
          return new Response(data, {
            status: 200,
            headers: { ...cors, "Content-Type": "application/json", "X-PrescSOS-Model": model },
          });
        }
        lastStatus = resp.status;
        lastText = await resp.text();
        if (resp.status === 401 || resp.status === 403) break;
      } catch (e) {
        lastText = e.message || String(e);
      }
    }

    return new Response(JSON.stringify({ error: lastText }), {
      status: lastStatus,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  },
};