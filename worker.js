/**
 * Cloudflare Worker — Secure Wake/Stop Proxy for GitHub Codespaces Minecraft Server
 *
 * Environment Variables / Secrets (set in Cloudflare Dashboard -> Settings -> Variables):
 *   GITHUB_TOKEN     (Secret)  Fine-grained PAT with "Codespaces: Read and write"
 *   GITHUB_REPO      (Text)    e.g. "kiliopbdalrhman-coder/minecraft-paper-26.2"
 *   CODESPACE_NAME   (Optional) Exact codespace name; if omitted, auto-picks the newest for GITHUB_REPO
 *   SERVER_IP        (Optional) e.g. "your-tunnel.joinmc.link" shown on the launcher page
 *   SERVER_VERSION   (Optional) e.g. "Paper 26.2"
 *   PLAYER_PIN       (Optional Secret) If set, /api/start requires matching `pin`
 *   ADMIN_PIN        (Optional Secret) If set, /api/stop requires matching `pin`
 *   ALLOWED_ORIGINS  (Optional) Comma-separated origins, e.g. "https://kiliopbdalrhman-coder.github.io"
 *                    (defaults to "*" if unset)
 *   START_COOLDOWN_S (Optional) Minimum seconds between /api/start calls (default 30)
 */

const GH_API = "https://api.github.com";
let lastStartAt = 0;

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "*";
  const allowedRaw = (env.ALLOWED_ORIGINS || "").trim();
  let allowOrigin = "*";
  if (allowedRaw) {
    const list = allowedRaw.split(",").map((s) => s.trim()).filter(Boolean);
    allowOrigin = list.includes(origin) ? origin : list[0];
  }
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Access-Pin",
    "Cache-Control": "no-store",
  };
}

function jsonResponse(data, status, request, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(request, env),
    },
  });
}

async function ghFetch(path, env, options = {}) {
  const resp = await fetch(`${GH_API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "mc-codespaces-wake-worker",
      ...(options.headers || {}),
    },
  });
  const text = await resp.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { ok: resp.ok, status: resp.status, body };
}

async function resolveCodespace(env) {
  if (env.CODESPACE_NAME) {
    const res = await ghFetch(`/user/codespaces/${encodeURIComponent(env.CODESPACE_NAME)}`, env);
    if (!res.ok) return { error: res };
    return { cs: res.body };
  }

  const targetRepo = (env.GITHUB_REPO || "kiliopbdalrhman-coder/minecraft-paper-26.2").trim();
  const repoRes = await ghFetch(`/repos/${targetRepo}/codespaces?per_page=30`, env);
  if (repoRes.ok && (repoRes.body?.codespaces || []).length) {
    const repoMatches = repoRes.body.codespaces.sort(
      (a, b) => new Date(b.last_used_at || b.created_at) - new Date(a.last_used_at || a.created_at)
    );
    return { cs: repoMatches[0] };
  }

  const targetLower = targetRepo.toLowerCase();
  const res = await ghFetch("/user/codespaces?per_page=30", env);
  if (!res.ok) return { error: repoRes.ok ? res : repoRes };

  const all = res.body?.codespaces || [];
  const matches = all
    .filter((c) => (c.repository?.full_name || "").toLowerCase() === targetLower)
    .sort((a, b) => new Date(b.last_used_at || b.created_at) - new Date(a.last_used_at || a.created_at));

  if (!matches.length) {
    const others = [...new Set(all.map((c) => c.repository?.full_name || c.name))].join(", ");
    const msg = others
      ? `No codespace found for ${targetRepo}. Found: ${others}`
      : `No codespace found for ${targetRepo}`;
    return { error: { status: 404, body: { message: msg } } };
  }
  return { cs: matches[0] };
}

function normalizeState(cs, env) {
  return {
    name: cs.name,
    displayName: cs.display_name || cs.name,
    state: cs.state, // Available, Starting, Rebuilding, Stopping, Shutdown, Stopped, etc.
    repository: cs.repository?.full_name || env.GITHUB_REPO || "",
    machine: cs.machine?.display_name || cs.machine?.name || "",
    lastUsedAt: cs.last_used_at || null,
    serverIp: env.SERVER_IP || "",
    serverVersion: env.SERVER_VERSION || "Paper 26.2",
    playerPinRequired: Boolean(env.PLAYER_PIN),
    adminPinRequired: Boolean(env.ADMIN_PIN),
  };
}

function timingSafeEqual(a, b) {
  const s1 = String(a || "");
  const s2 = String(b || "");
  if (s1.length !== s2.length) return false;
  let diff = 0;
  for (let i = 0; i < s1.length; i++) {
    diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  }
  return diff === 0;
}

async function readPin(request) {
  const hdr = request.headers.get("X-Access-Pin");
  if (hdr) return hdr.trim();
  try {
    const body = await request.json();
    return String(body?.pin || "").trim();
  } catch {
    return "";
  }
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (!env.GITHUB_TOKEN) {
      return jsonResponse({ error: "Worker missing GITHUB_TOKEN secret." }, 500, request, env);
    }

    if (path === "/" || path === "/api/health") {
      return jsonResponse({ ok: true, service: "mc-codespaces-wake-worker" }, 200, request, env);
    }

    if (path === "/api/status" && request.method === "GET") {
      const { cs, error } = await resolveCodespace(env);
      if (error) {
        return jsonResponse(
          { error: error.body?.message || "Failed to read codespace status" },
          error.status || 502,
          request,
          env
        );
      }
      return jsonResponse(normalizeState(cs, env), 200, request, env);
    }

    if (path === "/api/start" && request.method === "POST") {
      if (env.PLAYER_PIN) {
        const pin = await readPin(request);
        if (!timingSafeEqual(pin, env.PLAYER_PIN)) {
          return jsonResponse({ error: "رمز الدخول غير صحيح." }, 403, request, env);
        }
      }

      const cooldownMs = Number(env.START_COOLDOWN_S || 30) * 1000;
      const now = Date.now();
      if (now - lastStartAt < cooldownMs) {
        const waitSec = Math.ceil((cooldownMs - (now - lastStartAt)) / 1000);
        return jsonResponse(
          { error: `انتظر ${waitSec} ثانية قبل إعادة المحاولة.` },
          429,
          request,
          env
        );
      }

      const { cs, error } = await resolveCodespace(env);
      if (error) {
        return jsonResponse(
          { error: error.body?.message || "Failed to find codespace" },
          error.status || 502,
          request,
          env
        );
      }

      if (cs.state === "Available" || cs.state === "Starting") {
        return jsonResponse({ ...normalizeState(cs, env), alreadyRunning: true }, 200, request, env);
      }

      lastStartAt = now;
      const startRes = await ghFetch(
        `/user/codespaces/${encodeURIComponent(cs.name)}/start`,
        env,
        { method: "POST" }
      );
      if (!startRes.ok) {
        return jsonResponse(
          { error: startRes.body?.message || "Failed to start codespace" },
          startRes.status || 502,
          request,
          env
        );
      }

      return jsonResponse(normalizeState(startRes.body || cs, env), 200, request, env);
    }

    if (path === "/api/stop" && request.method === "POST") {
      if (env.ADMIN_PIN) {
        const pin = await readPin(request);
        if (!timingSafeEqual(pin, env.ADMIN_PIN)) {
          return jsonResponse({ error: "رمز المشرف غير صحيح." }, 403, request, env);
        }
      }

      const { cs, error } = await resolveCodespace(env);
      if (error) {
        return jsonResponse(
          { error: error.body?.message || "Failed to find codespace" },
          error.status || 502,
          request,
          env
        );
      }

      if (cs.state === "Shutdown" || cs.state === "Stopped" || cs.state === "Stopping") {
        return jsonResponse({ ...normalizeState(cs, env), alreadyStopped: true }, 200, request, env);
      }

      const stopRes = await ghFetch(
        `/user/codespaces/${encodeURIComponent(cs.name)}/stop`,
        env,
        { method: "POST" }
      );
      if (!stopRes.ok) {
        return jsonResponse(
          { error: stopRes.body?.message || "Failed to stop codespace" },
          stopRes.status || 502,
          request,
          env
        );
      }

      return jsonResponse(normalizeState(stopRes.body || cs, env), 200, request, env);
    }

    return jsonResponse({ error: "Not found" }, 404, request, env);
  },
};
