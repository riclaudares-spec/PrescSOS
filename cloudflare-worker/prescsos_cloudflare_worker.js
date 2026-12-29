/**
 * prescsos_cloudflare_worker.js — Proxy Seguro e Gratuito para PrescSOS (PrescIA + ECG-IA)
 * Modelo padrão padronizado: Gemini 3.8 Flash (com failover resiliente para 3.5 Flash-Lite e 3.1 Flash-Lite
 * em caso de pico temporário 503/429 ou timeout).
 *
 * Compatível com chaves do Google AI Studio (AQ.... / AIza...) e Vertex AI Express (AQ....).
 * - Secret: GEMINI_API_KEY (gravado com `npx wrangler secret put GEMINI_API_KEY`, NUNCA no Git)
 * - Var:    ALLOWED_ORIGIN (vazio para CORS dinâmico no GitHub Pages + previews + PWA)
 */

const DEFAULT_MODEL = "gemini-3.8-flash";
const FALLBACK_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
];
const DAILY_LIMIT_PER_IP = 60;

const ipUsage = new Map();
const unavailableModels = new Set();

function getCorsHeaders(origin, allowedOrigin) {
  let allow = "*";
  const configured = (allowedOrigin || "").trim();
  const isLocal =
    origin &&
    (origin.startsWith("http://localhost") || origin.startsWith("http://127.0.0.1"));
  if (configured) {
    allow = origin === configured || isLocal ? origin : configured;
  } else if (origin) {
    allow = origin;
  }
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Expose-Headers": "X-PrescSOS-Model",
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

function normalizeRequestedModel(requested) {
  const m = String(requested || "").trim();
  // Migra automaticamente modelos legados (2.0 / 2.5 / 1.5) para o padrão Gemini 3.8 Flash
  if (!m || /^gemini-(1\.5|2\.0|2\.5)-/i.test(m)) {
    return DEFAULT_MODEL;
  }
  return m;
}

function buildPayloadForModel(payload, model) {
  if (!payload || typeof payload !== "object") return payload;
  const cloned = JSON.parse(JSON.stringify(payload));
  cloned.generationConfig = cloned.generationConfig || {};

  if (/^gemini-3\.8-/i.test(model)) {
    // Gemini 3.8 Flash suporta thinkingLevel "low" (não aceita "minimal" nem thinkingBudget: 0)
    cloned.generationConfig.thinkingConfig = { thinkingLevel: "low" };
    if (!cloned.generationConfig.maxOutputTokens || cloned.generationConfig.maxOutputTokens < 2048) {
      cloned.generationConfig.maxOutputTokens = 2048;
    }
  } else {
    // Gemini 3.5 Flash-Lite / 3.1 Flash-Lite: omite thinkingConfig para resposta sub-segundo e JSON limpo
    if (cloned.generationConfig.thinkingConfig) {
      delete cloned.generationConfig.thinkingConfig;
    }
    if (!cloned.generationConfig.maxOutputTokens || cloned.generationConfig.maxOutputTokens < 1200) {
      cloned.generationConfig.maxOutputTokens = 1200;
    }
  }
  return cloned;
}

async function callGoogleEndpoint(url, apiKey, bodyStr, timeoutMs) {
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: bodyStr,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const cors = getCorsHeaders(origin, env.ALLOWED_ORIGIN || "");

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    if (request.method !== "POST") {
      return new Response(
        JSON.stringify({
          status: "ok",
          service: "prescsos-ai-proxy",
          defaultModel: DEFAULT_MODEL,
          use: "POST",
        }),
        {
          status: request.method === "GET" ? 200 : 405,
          headers: { ...cors, "Content-Type": "application/json" },
        }
      );
    }

    const apiKey = String(env.GEMINI_API_KEY || "").trim().replace(/^["']|["']$/g, "");
    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: "Secret GEMINI_API_KEY não configurada no Cloudflare Worker." }),
        {
          status: 500,
          headers: { ...cors, "Content-Type": "application/json" },
        }
      );
    }

    const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
    if (!checkRateLimit(clientIp)) {
      return new Response(
        JSON.stringify({
          error:
            "Limite diário compartilhado atingido neste aparelho. Ative sua chave pessoal gratuita nas configurações da IA ou use o modo offline.",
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

    const requestedModel = normalizeRequestedModel(reqBody && reqBody.model);
    const rawPayload = (reqBody && reqBody.payload) || reqBody;
    const allModels = [requestedModel, ...FALLBACK_MODELS.filter((m) => m !== requestedModel)];
    const availableFirst = allModels.filter((m) => !unavailableModels.has(m));
    const modelsToTry = availableFirst.length ? availableFirst : allModels;
    const isAqKey = apiKey.startsWith("AQ.");

    let lastStatus = 502;
    let lastText = "Falha temporária no serviço de IA.";

    for (const model of modelsToTry) {
      const bodyStr = JSON.stringify(buildPayloadForModel(rawPayload, model));
      const studioUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const vertexExpressUrl = `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(model)}:generateContent`;
      // Timeout equilibrado por tentativa para failover rápido sem travar o plantão
      const timeoutMs = /^gemini-3\.8-/i.test(model) ? 11000 : 10000;

      try {
        let resp = await callGoogleEndpoint(studioUrl, apiKey, bodyStr, timeoutMs);

        if (!resp.ok && isAqKey && (resp.status === 401 || resp.status === 403)) {
          const expressResp = await callGoogleEndpoint(vertexExpressUrl, apiKey, bodyStr, timeoutMs);
          if (expressResp.ok) {
            resp = expressResp;
          } else {
            lastStatus = expressResp.status;
            lastText = await expressResp.text();
            continue;
          }
        }

        if (resp.ok) {
          const data = await resp.text();
          return new Response(data, {
            status: 200,
            headers: {
              ...cors,
              "Content-Type": "application/json",
              "X-PrescSOS-Model": model,
            },
          });
        }

        if (resp.status === 404) {
          unavailableModels.add(model);
        }
        lastStatus = resp.status;
        lastText = await resp.text();
        if (resp.status === 400) break;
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