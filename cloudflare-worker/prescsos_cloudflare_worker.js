/**
 * prescsos_cloudflare_worker.js — Proxy Seguro e Gratuito para PrescSOS (PrescIA + ECG-IA)
 * Compatível com chaves novas do Google AI Studio (AQ....), Vertex AI Express (AQ....) e chaves legadas (AIza...).
 *
 * Como publicar / atualizar no Cloudflare:
 * 1. Acesse https://dash.cloudflare.com -> Workers & Pages -> prescsos-ai-proxy -> Edit code
 * 2. Cole TODO este código -> Deploy (ou execute `npx wrangler deploy` em cloudflare-worker/)
 * 3. Em Settings -> Variables and Secrets -> GEMINI_API_KEY (Secret) -> salve sua chave AQ... (ou AIza...)
 *    (NUNCA coloque a chave em texto aberto no GitHub Pages!)
 * 4. (Opcional) ALLOWED_ORIGIN: deixe vazio para permitir GitHub Pages + previews + PWA,
 *    ou defina https://riclaudares-spec.github.io
 */

const FALLBACK_MODELS = [
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-2.0-flash",
];
const DAILY_LIMIT_PER_IP = 40;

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

function buildPayloadForModel(payload, model) {
  if (!model.includes("2.5") && payload && payload.generationConfig && payload.generationConfig.thinkingConfig) {
    const cloned = JSON.parse(JSON.stringify(payload));
    delete cloned.generationConfig.thinkingConfig;
    return cloned;
  }
  return payload;
}

async function callGoogleEndpoint(url, apiKey, bodyStr) {
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: bodyStr,
    signal: AbortSignal.timeout(18000),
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
      return new Response(JSON.stringify({ status: "ok", service: "prescsos-ai-proxy", use: "POST" }), {
        status: request.method === "GET" ? 200 : 405,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    const apiKey = String(env.GEMINI_API_KEY || "").trim().replace(/^["']|["']$/g, "");
    if (!apiKey) {
      return new Response(JSON.stringify({ error: "Secret GEMINI_API_KEY não configurada no Cloudflare Worker." }), {
        status: 500,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
    if (!checkRateLimit(clientIp)) {
      return new Response(
        JSON.stringify({
          error: "Limite diário compartilhado atingido neste aparelho. Ative sua chave pessoal nas configurações da IA ou use o modo offline.",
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

      try {
        // 1. Tenta Gemini API (Google AI Studio — aceita chaves AQ. e AIza via x-goog-api-key)
        let resp = await callGoogleEndpoint(studioUrl, apiKey, bodyStr);

        // 2. Se for chave AQ. vinculada ao Vertex AI Express (retorna 401/403 no Studio), tenta automaticamente o endpoint Express
        if (!resp.ok && isAqKey && (resp.status === 401 || resp.status === 403)) {
          const expressResp = await callGoogleEndpoint(vertexExpressUrl, apiKey, bodyStr);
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
            headers: { ...cors, "Content-Type": "application/json", "X-PrescSOS-Model": model },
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