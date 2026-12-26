/**
 * All-in-One Secret-URL Cloudflare Worker for GitHub Codespaces Minecraft Server
 *
 * Security:
 *   - Store GITHUB_TOKEN as a Cloudflare **Secret** (NEVER put tokens in GitHub or HTML).
 *   - Store SECRET_PATH as a Cloudflare **Secret** (e.g. a 40+ char random slug).
 *     Anyone visiting "/" or any wrong path gets a plain 404 Not Found.
 *     Anyone with the EXACT secret link:
 *       https://<your-worker>.workers.dev/<SECRET_PATH>
 *     gets the ready-to-use Arabic launcher UI directly connected to your server
 *     (turn ON, turn OFF, auto-create Codespace if missing, copy playit.gg IP).
 *
 * Environment Variables / Secrets in Cloudflare Dashboard -> Settings -> Variables:
 *   GITHUB_TOKEN     (Secret)  Classic PAT with `codespace` scope (simplest)
 *                              OR Fine-grained PAT with `Codespaces: Read and write`
 *   SECRET_PATH      (Secret)  Long random slug, e.g. "k8x9mQ..." (no leading/trailing slash)
 *   GITHUB_REPO      (Text)    Default: "kiliopbdalrhman-coder/minecraft-paper-26.2"
 *   CODESPACE_NAME   (Optional) Exact codespace name (auto-detected if omitted)
 *   SERVER_IP        (Optional) Your playit.gg IP, e.g. "something.gl.joinmc.link"
 *   SERVER_VERSION   (Optional) Default: "Paper 26.2"
 *   START_COOLDOWN_S (Optional) Minimum seconds between /api/start calls (default 15)
 *   ALLOWED_ORIGINS  (Optional) Only used when calling JSON API without SECRET_PATH
 */

const GH_API = "https://api.github.com";
const DEFAULT_REPO = "kiliopbdalrhman-coder/minecraft-paper-26.2";
let lastStartAt = 0;

function timingSafeEqual(a, b) {
  const s1 = String(a || "");
  const s2 = String(b || "");
  if (s1.length !== s2.length || s1.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < s1.length; i++) {
    diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  }
  return diff === 0;
}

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
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

function notFoundResponse() {
  return new Response("Not Found", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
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

async function ghFetch(path, env, options = {}) {
  const resp = await fetch(`${GH_API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "mc-codespaces-secret-launcher",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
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
  const targetRepo = (env.GITHUB_REPO || DEFAULT_REPO).trim();
  if (env.CODESPACE_NAME) {
    const res = await ghFetch(`/user/codespaces/${encodeURIComponent(env.CODESPACE_NAME)}`, env);
    if (!res.ok) return { error: res };
    return { cs: res.body };
  }

  let repoErr = null;
  const repoRes = await ghFetch(`/repos/${targetRepo}/codespaces?per_page=30`, env);
  if (repoRes.ok) {
    const repoList = (repoRes.body?.codespaces || []).sort(
      (a, b) => new Date(b.last_used_at || b.created_at) - new Date(a.last_used_at || a.created_at)
    );
    if (repoList.length) return { cs: repoList[0] };
  } else {
    repoErr = repoRes;
  }

  const targetLower = targetRepo.toLowerCase();
  const userRes = await ghFetch("/user/codespaces?per_page=30", env);
  if (userRes.ok) {
    const all = userRes.body?.codespaces || [];
    const matches = all
      .filter((c) => (c.repository?.full_name || "").toLowerCase() === targetLower)
      .sort((a, b) => new Date(b.last_used_at || b.created_at) - new Date(a.last_used_at || a.created_at));
    if (matches.length) return { cs: matches[0] };
    if (all.length > 0) {
      const others = [...new Set(all.map((c) => c.repository?.full_name || c.name))].join("، ");
      return {
        missing: false,
        error: {
          status: 404,
          body: { message: `ما كاينش Codespace لـ ${targetRepo}. الموجود في حسابك: ${others}` },
        },
      };
    }
  } else if (repoErr && (repoErr.status === 401 || repoErr.status === 403)) {
    return { error: repoErr };
  }

  if (repoErr && (repoErr.status === 401 || repoErr.status === 403)) {
    return { error: repoErr };
  }

  return {
    missing: true,
    repository: targetRepo,
  };
}

function normalizeState(cs, env) {
  return {
    name: cs.name,
    displayName: cs.display_name || cs.name,
    state: cs.state,
    repository: cs.repository?.full_name || env.GITHUB_REPO || DEFAULT_REPO,
    machine: cs.machine?.display_name || cs.machine?.name || "",
    lastUsedAt: cs.last_used_at || null,
    serverIp: env.SERVER_IP || "",
    serverVersion: env.SERVER_VERSION || "Paper 26.2",
    missing: false,
  };
}

function escapeHtml(str) {
  return String(str || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderLauncherHtml(apiBase, env) {
  const repo = env.GITHUB_REPO || DEFAULT_REPO;
  const serverIp = env.SERVER_IP || "";
  const version = env.SERVER_VERSION || "Paper 26.2";

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>تشغيل سيرفر ماينكرافت — ${escapeHtml(version)}</title>
  <meta name="theme-color" content="#0f1311" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%2310b981'%3E%3Cpath d='M12 2 3 7v10l9 5 9-5V7l-9-5z'/%3E%3C/svg%3E" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&family=JetBrains+Mono:wght@500;600&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg:#0f1311; --elev:#161b18; --surface:#1b221e; --hover:#222b26; --sunk:#111613;
      --border:rgba(232,240,235,0.09); --border-strong:rgba(232,240,235,0.16);
      --text:#eef3ef; --muted:#9eb0a5; --dim:#73857b;
      --em:#10b981; --em-deep:#059669; --em-soft:rgba(16,185,129,0.14); --em-text:#6ee7b7;
      --am:#f59e0b; --am-soft:rgba(245,158,11,0.14); --am-text:#fcd34d;
      --dn:#ef4444; --dn-soft:rgba(239,68,68,0.13); --dn-text:#fca5a5;
      --sl:#94a3b8; --sl-soft:rgba(148,163,184,0.13);
      --font:"Cairo",system-ui,sans-serif; --mono:"JetBrains Mono",ui-monospace,monospace;
    }
    *{box-sizing:border-box}
    body{
      margin:0; min-height:100vh; font-family:var(--font); color:var(--text);
      background:
        radial-gradient(ellipse 80% 55% at 50% -10%, rgba(16,185,129,0.14), transparent 60%),
        linear-gradient(180deg,#0d1210 0%,#0f1311 45%,#0c0f0e 100%);
      display:flex; align-items:center; justify-content:center; padding:20px 14px;
    }
    .wrap{width:min(100%, 660px)}
    .card{
      background:var(--surface); border:1px solid var(--border); border-radius:22px;
      overflow:hidden; box-shadow:0 24px 60px rgba(0,0,0,0.48);
    }
    .head{
      padding:26px 26px 22px; border-bottom:1px solid var(--border);
      background:linear-gradient(180deg, rgba(16,185,129,0.09) 0%, rgba(27,34,30,0) 100%);
      display:flex; align-items:flex-end; justify-content:space-between; gap:14px; flex-wrap:wrap;
    }
    h1{margin:0 0 4px; font-size:clamp(1.4rem,4vw,1.8rem); font-weight:800; line-height:1.25}
    .sub{margin:0; color:var(--muted); font-size:0.9rem}
    .badge{
      display:inline-flex; align-items:center; gap:8px; padding:7px 14px; border-radius:999px;
      font-size:0.85rem; font-weight:700; border:1px solid var(--border);
      background:var(--sl-soft); color:var(--sl); white-space:nowrap;
    }
    .dot{width:9px; height:9px; border-radius:50%; background:currentColor}
    .badge[data-state="online"]{background:var(--em-soft); color:var(--em-text); border-color:rgba(16,185,129,0.34)}
    .badge[data-state="starting"],.badge[data-state="stopping"]{background:var(--am-soft); color:var(--am-text); border-color:rgba(245,158,11,0.34)}
    .badge[data-state="starting"] .dot,.badge[data-state="stopping"] .dot{animation:pulse 1.2s ease-in-out infinite}
    .badge[data-state="error"]{background:var(--dn-soft); color:var(--dn-text); border-color:rgba(239,68,68,0.34)}
    @keyframes pulse{0%,100%{opacity:1}50%{opacity:.35}}
    .body{padding:24px 26px 26px; display:flex; flex-direction:column; gap:18px}
    .ip-bar{
      display:flex; align-items:center; justify-content:space-between; gap:12px;
      padding:12px 14px 12px 16px; border-radius:16px; background:var(--sunk); border:1px solid var(--border);
    }
    .ip-label{display:block; font-size:0.75rem; color:var(--dim)}
    .ip-val{display:block; font-family:var(--mono); font-size:0.98rem; font-weight:600; direction:ltr; text-align:right; word-break:break-all}
    .copy{
      height:38px; padding:0 14px; border-radius:10px; border:1px solid var(--border-strong);
      background:var(--elev); color:var(--text); font-family:inherit; font-weight:700; font-size:0.84rem; cursor:pointer; flex-shrink:0;
    }
    .copy:hover{background:var(--hover)}
    .copy.copied{background:var(--em-soft); color:var(--em-text); border-color:rgba(16,185,129,0.4)}
    .actions{display:flex; gap:12px; flex-wrap:wrap}
    .btn{
      flex:1 1 220px; min-height:54px; padding:12px 20px; border-radius:16px; border:1px solid transparent;
      font-family:inherit; font-size:1.02rem; font-weight:800; cursor:pointer;
      display:inline-flex; align-items:center; justify-content:center; gap:9px;
      transition:filter .15s, transform .12s;
    }
    .btn:active:not(:disabled){transform:scale(0.99)}
    .btn:disabled{opacity:.75; cursor:not-allowed}
    .btn-on{
      background:linear-gradient(180deg,#16c78d 0%,#0d9f70 100%); color:#062118;
      box-shadow:0 10px 26px rgba(16,185,129,0.24), inset 0 1px 0 rgba(255,255,255,0.22);
    }
    .btn-on:hover:not(:disabled){filter:brightness(1.06)}
    .btn-online{background:#1d3329; color:var(--em-text); border-color:rgba(16,185,129,0.35); box-shadow:none}
    .btn-busy{background:#2c2717; color:var(--am-text); border-color:rgba(245,158,11,0.35); box-shadow:none}
    .btn-off{
      flex:0 1 auto; min-height:54px; padding:0 20px; background:var(--elev);
      color:var(--text); border-color:var(--border-strong); font-size:0.94rem;
    }
    .btn-off:hover:not(:disabled){background:var(--dn-soft); color:var(--dn-text); border-color:rgba(239,68,68,0.35)}
    .prog{display:none; flex-direction:column; gap:7px}
    .prog.show{display:flex}
    .prog-top{display:flex; justify-content:space-between; font-size:0.84rem; color:var(--muted)}
    .track{height:7px; border-radius:999px; background:var(--sunk); border:1px solid var(--border); overflow:hidden}
    .fill{height:100%; width:12%; background:linear-gradient(90deg,var(--em-deep),var(--em)); transition:width .5s}
    .meta{
      display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px;
      border-top:1px solid var(--border); padding-top:16px;
    }
    .m-label{display:block; font-size:0.75rem; color:var(--dim)}
    .m-val{font-size:0.9rem; font-weight:700}
    .m-val.mono{font-family:var(--mono); direction:ltr; text-align:right}
    .errbox{
      display:none; padding:12px 14px; border-radius:12px; font-size:0.86rem;
      background:var(--dn-soft); border:1px solid rgba(239,68,68,0.3); color:var(--dn-text); line-height:1.55;
    }
    .errbox.show{display:block}
    .foot{margin-top:14px; text-align:center; font-size:0.78rem; color:var(--dim)}
    .spin{width:18px; height:18px; border:2.5px solid rgba(252,211,77,.28); border-top-color:currentColor; border-radius:50%; animation:sp .75s linear infinite}
    @keyframes sp{to{transform:rotate(360deg)}}
    .toast{
      position:fixed; bottom:20px; left:50%; transform:translateX(-50%) translateY(16px);
      background:#10241b; color:var(--em-text); border:1px solid rgba(16,185,129,0.35);
      padding:9px 18px; border-radius:999px; font-weight:700; font-size:0.86rem;
      opacity:0; pointer-events:none; transition:all .2s;
    }
    .toast.err{background:#271314; color:var(--dn-text); border-color:rgba(239,68,68,0.35)}
    .toast.show{opacity:1; transform:translateX(-50%) translateY(0)}
    @media(max-width:560px){
      .head,.body{padding:18px}
      .ip-bar{flex-wrap:wrap}
      .copy,.btn-off{width:100%}
      .meta{grid-template-columns:1fr 1fr}
      .meta>div:last-child{grid-column:1/-1; display:flex; justify-content:space-between; border-top:1px solid var(--border); padding-top:10px}
    }
  </style>
</head>
<body>
  <div class="wrap">
    <main class="card">
      <header class="head">
        <div>
          <h1>بوابة تشغيل السيرفر</h1>
          <p class="sub">${escapeHtml(version)} • نوم تلقائي بعد 12 دقيقة بلا لاعبين</p>
        </div>
        <div class="badge" id="badge" data-state="sleeping"><span class="dot"></span><span id="badgeTxt">جاري الفحص...</span></div>
      </header>
      <section class="body">
        <div class="errbox" id="errBox"></div>
        <div class="ip-bar">
          <div>
            <span class="ip-label">عنوان السيرفر (playit.gg)</span>
            <span class="ip-val" id="ipVal">${escapeHtml(serverIp || "— أضف SERVER_IP في إعدادات Cloudflare —")}</span>
          </div>
          <button type="button" class="copy" id="copyBtn">نسخ الـ IP</button>
        </div>
        <div class="actions">
          <button type="button" class="btn btn-on" id="startBtn">شغّل السيرفر الآن</button>
          <button type="button" class="btn btn-off" id="stopBtn" hidden>إدخال في وضع النوم</button>
          <button type="button" class="btn btn-off" id="refBtn" style="flex:0 0 auto">تحديث</button>
        </div>
        <div class="prog" id="prog">
          <div class="prog-top"><span id="progLbl">جاري إيقاظ السيرفر...</span><span id="progTime" style="font-family:var(--mono);direction:ltr">0:00</span></div>
          <div class="track"><div class="fill" id="progFill"></div></div>
        </div>
        <div class="meta">
          <div><span class="m-label">اللاعبين المتصلين</span><div class="m-val mono" id="players">—</div></div>
          <div><span class="m-label">النوم التلقائي</span><div class="m-val">12 دقيقة بلا لاعبين</div></div>
          <div><span class="m-label">آخر فحص</span><div class="m-val mono" id="checked">—</div></div>
        </div>
      </section>
    </main>
    <p class="foot">مربوط مباشرة بـ ${escapeHtml(repo)} • رابط سري خاص (لا تنشره للعامة)</p>
  </div>
  <div class="toast" id="toast"></div>
  <script>
    (() => {
      const API = ${JSON.stringify(apiBase)};
      const SERVER_IP = ${JSON.stringify(serverIp)};
      const badge = document.getElementById("badge");
      const badgeTxt = document.getElementById("badgeTxt");
      const errBox = document.getElementById("errBox");
      const startBtn = document.getElementById("startBtn");
      const stopBtn = document.getElementById("stopBtn");
      const refBtn = document.getElementById("refBtn");
      const copyBtn = document.getElementById("copyBtn");
      const ipVal = document.getElementById("ipVal");
      const prog = document.getElementById("prog");
      const progLbl = document.getElementById("progLbl");
      const progTime = document.getElementById("progTime");
      const progFill = document.getElementById("progFill");
      const players = document.getElementById("players");
      const checked = document.getElementById("checked");
      const toast = document.getElementById("toast");

      let state = "sleeping", pollT = null, bootT = null, bootAt = null, toastT = null;
      let currentIp = SERVER_IP;

      const showToast = (msg, err=false) => {
        toast.textContent = msg;
        toast.classList.toggle("err", err);
        toast.classList.add("show");
        clearTimeout(toastT);
        toastT = setTimeout(() => toast.classList.remove("show"), 3200);
      };
      const showErr = (msg) => {
        errBox.textContent = msg || "";
        errBox.classList.toggle("show", Boolean(msg));
      };
      const nowStr = () => new Date().toLocaleTimeString("en-GB", {hour12:false});
      const fmt = (s) => Math.floor(s/60) + ":" + String(s%60).padStart(2,"0");

      const startTimer = (lbl) => {
        progLbl.textContent = lbl;
        prog.classList.add("show");
        if (!bootAt) bootAt = Date.now();
        clearInterval(bootT);
        const tick = () => {
          const e = Math.floor((Date.now()-bootAt)/1000);
          progTime.textContent = fmt(e);
          progFill.style.width = Math.min(92, 12 + e * 1.15) + "%";
        };
        tick(); bootT = setInterval(tick, 1000);
      };
      const stopTimer = () => {
        clearInterval(bootT); bootT = null; bootAt = null;
        prog.classList.remove("show"); progFill.style.width = "12%";
      };

      const render = (s, customLbl) => {
        state = s;
        badge.dataset.state = s;
        const map = {
          sleeping:"نائم (متوقف)", starting:"جاري التشغيل...", online:"شغال ومتاح",
          stopping:"جاري الإيقاف...", missing:"لا يوجد Codespace بعد", error:"تعذر الاتصال"
        };
        badgeTxt.textContent = customLbl || map[s] || s;
        startBtn.className = "btn btn-on";
        if (s === "online") {
          startBtn.disabled = true;
          startBtn.className = "btn btn-online";
          startBtn.textContent = "السيرفر شغال — انسخ الـ IP وادخل";
          stopBtn.hidden = false; stopBtn.disabled = false; stopTimer();
        } else if (s === "starting") {
          startBtn.disabled = true; startBtn.className = "btn btn-busy";
          startBtn.innerHTML = '<span class="spin"></span><span>جاري إيقاظ السيرفر...</span>';
          stopBtn.hidden = true; startTimer("جاري تشغيل الـ Codespace وسيرفر ماينكرافت...");
        } else if (s === "stopping") {
          startBtn.disabled = true; startBtn.className = "btn btn-busy";
          startBtn.innerHTML = '<span class="spin"></span><span>جاري الإدخال في وضع النوم...</span>';
          stopBtn.hidden = true; startTimer("جاري إيقاف السيرفر بأمان...");
        } else if (s === "missing") {
          startBtn.disabled = false;
          startBtn.textContent = "إنشاء Codespace وتشغيل السيرفر";
          stopBtn.hidden = true; stopTimer(); players.textContent = "—";
        } else {
          startBtn.disabled = false;
          startBtn.textContent = "شغّل السيرفر الآن";
          stopBtn.hidden = true; stopTimer(); players.textContent = "—";
        }
      };

      const fetchPlayers = async (ip) => {
        if (!ip) return;
        try {
          const r = await fetch("https://api.mcsrvstat.us/3/" + encodeURIComponent(ip));
          const d = await r.json();
          players.textContent = (d.online && d.players) ? (d.players.online + " / " + (d.players.max || 20)) : "يقلع...";
        } catch { players.textContent = "—"; }
      };

      const mapGh = (raw) => {
        const x = String(raw || "").toLowerCase();
        if (x === "available") return "online";
        if (["starting","rebuilding","provisioning","queued"].includes(x)) return "starting";
        if (["stopping","shuttingdown"].includes(x)) return "stopping";
        return "sleeping";
      };

      const poll = (ms) => { clearTimeout(pollT); pollT = setTimeout(() => refresh(true), ms); };

      async function refresh(silent = false) {
        try {
          const r = await fetch(API + "/api/status", { cache: "no-store" });
          const d = await r.json().catch(() => ({}));
          checked.textContent = nowStr();
          if (!r.ok) {
            render("error");
            showErr(d.error || ("خطأ HTTP " + r.status));
            if (!silent) showToast(d.error || "خطأ في الاتصال", true);
            return;
          }
          showErr("");
          if (d.serverIp) { currentIp = d.serverIp; ipVal.textContent = currentIp; }
          if (d.missing) {
            render("missing");
            return;
          }
          const st = mapGh(d.state);
          render(st);
          if (st === "online") fetchPlayers(currentIp);
          poll((st === "starting" || st === "stopping") ? 5000 : 15000);
        } catch (e) {
          checked.textContent = nowStr();
          render("error");
          showErr(e.message || "تعذر الاتصال بالسيرفر");
        }
      }

      startBtn.addEventListener("click", async () => {
        try {
          showErr("");
          render("starting");
          const r = await fetch(API + "/api/start", { method: "POST" });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) {
            render("sleeping");
            showErr(d.error || ("فشل التشغيل HTTP " + r.status));
            showToast(d.error || "فشل التشغيل", true);
            return;
          }
          showToast(d.created ? "تم إنشاء Codespace جديد وتشغيله!" : "تم إرسال أمر تشغيل السيرفر!");
          poll(4000);
        } catch (e) {
          render("sleeping");
          showErr(e.message || "خطأ غير متوقع");
        }
      });

      stopBtn.addEventListener("click", async () => {
        try {
          showErr("");
          render("stopping");
          const r = await fetch(API + "/api/stop", { method: "POST" });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) {
            render("online");
            showErr(d.error || ("فشل الإيقاف HTTP " + r.status));
            showToast(d.error || "فشل الإيقاف", true);
            return;
          }
          showToast("تم إرسال أمر إدخال السيرفر في وضع النوم!");
          poll(4000);
        } catch (e) {
          render("online");
          showErr(e.message || "خطأ غير متوقع");
        }
      });

      refBtn.addEventListener("click", () => refresh(false));

      copyBtn.addEventListener("click", async () => {
        if (!currentIp) return showToast("أضف SERVER_IP في متغيرات Cloudflare", true);
        try {
          await navigator.clipboard.writeText(currentIp);
          copyBtn.classList.add("copied"); copyBtn.textContent = "تم النسخ!";
          showToast("تم نسخ العنوان: " + currentIp);
          setTimeout(() => { copyBtn.classList.remove("copied"); copyBtn.textContent = "نسخ الـ IP"; }, 2000);
        } catch { showToast("انسخ العنوان يدوياً", true); }
      });

      refresh(true);
    })();
  </script>
</body>
</html>`;
}

async function handleApi(subPath, request, env, requirePin) {
  if (subPath === "/api/health") {
    return jsonResponse({ ok: true, service: "mc-codespaces-secret-launcher" }, 200, request, env);
  }

  if (subPath === "/api/status" && request.method === "GET") {
    const res = await resolveCodespace(env);
    if (res.missing) {
      return jsonResponse(
        {
          missing: true,
          state: "missing",
          repository: res.repository,
          serverIp: env.SERVER_IP || "",
          serverVersion: env.SERVER_VERSION || "Paper 26.2",
        },
        200,
        request,
        env
      );
    }
    if (res.error) {
      return jsonResponse(
        { error: res.error.body?.message || "Failed to read codespace status" },
        res.error.status || 502,
        request,
        env
      );
    }
    return jsonResponse(normalizeState(res.cs, env), 200, request, env);
  }

  if (subPath === "/api/start" && request.method === "POST") {
    if (requirePin && env.PLAYER_PIN) {
      const pin = await readPin(request);
      if (!timingSafeEqual(pin, env.PLAYER_PIN)) {
        return jsonResponse({ error: "رمز الدخول غير صحيح." }, 403, request, env);
      }
    }

    const cooldownMs = Number(env.START_COOLDOWN_S || 15) * 1000;
    const now = Date.now();
    if (now - lastStartAt < cooldownMs) {
      const waitSec = Math.ceil((cooldownMs - (now - lastStartAt)) / 1000);
      return jsonResponse({ error: `انتظر ${waitSec} ثانية قبل إعادة المحاولة.` }, 429, request, env);
    }

    const res = await resolveCodespace(env);
    if (res.missing) {
      lastStartAt = now;
      const createRes = await ghFetch(`/repos/${res.repository}/codespaces`, env, {
        method: "POST",
        body: JSON.stringify({ ref: "main" }),
      });
      if (!createRes.ok) {
        return jsonResponse(
          { error: createRes.body?.message || "Failed to create codespace" },
          createRes.status || 502,
          request,
          env
        );
      }
      return jsonResponse({ ...normalizeState(createRes.body, env), created: true }, 200, request, env);
    }

    if (res.error) {
      return jsonResponse(
        { error: res.error.body?.message || "Failed to find codespace" },
        res.error.status || 502,
        request,
        env
      );
    }

    if (res.cs.state === "Available" || res.cs.state === "Starting") {
      return jsonResponse({ ...normalizeState(res.cs, env), alreadyRunning: true }, 200, request, env);
    }

    lastStartAt = now;
    const startRes = await ghFetch(`/user/codespaces/${encodeURIComponent(res.cs.name)}/start`, env, {
      method: "POST",
    });
    if (!startRes.ok) {
      return jsonResponse(
        { error: startRes.body?.message || "Failed to start codespace" },
        startRes.status || 502,
        request,
        env
      );
    }
    return jsonResponse(normalizeState(startRes.body || res.cs, env), 200, request, env);
  }

  if (subPath === "/api/stop" && request.method === "POST") {
    if (requirePin && env.ADMIN_PIN) {
      const pin = await readPin(request);
      if (!timingSafeEqual(pin, env.ADMIN_PIN)) {
        return jsonResponse({ error: "رمز المشرف غير صحيح." }, 403, request, env);
      }
    }

    const res = await resolveCodespace(env);
    if (res.missing) {
      return jsonResponse({ missing: true, alreadyStopped: true }, 200, request, env);
    }
    if (res.error) {
      return jsonResponse(
        { error: res.error.body?.message || "Failed to find codespace" },
        res.error.status || 502,
        request,
        env
      );
    }

    if (res.cs.state === "Shutdown" || res.cs.state === "Stopped" || res.cs.state === "Stopping") {
      return jsonResponse({ ...normalizeState(res.cs, env), alreadyStopped: true }, 200, request, env);
    }

    const stopRes = await ghFetch(`/user/codespaces/${encodeURIComponent(res.cs.name)}/stop`, env, {
      method: "POST",
    });
    if (!stopRes.ok) {
      return jsonResponse(
        { error: stopRes.body?.message || "Failed to stop codespace" },
        stopRes.status || 502,
        request,
        env
      );
    }
    return jsonResponse(normalizeState(stopRes.body || res.cs, env), 200, request, env);
  }

  return notFoundResponse();
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    if (!env.GITHUB_TOKEN) {
      return jsonResponse({ error: "Worker missing GITHUB_TOKEN secret." }, 500, request, env);
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const secret = (env.SECRET_PATH || "").replace(/^\/+|\/+$/g, "");

    // Secret-URL All-in-One Mode (recommended for a single private unguessable link)
    if (secret) {
      const prefix = `/${secret}`;
      const given = pathname.slice(1).split("/")[0];
      if (!timingSafeEqual(given, secret)) {
        return notFoundResponse();
      }
      const subPath = pathname.slice(prefix.length) || "/";
      if (subPath === "/" && request.method === "GET") {
        return new Response(renderLauncherHtml(prefix, env), {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Robots-Tag": "noindex, nofollow",
          },
        });
      }
      return handleApi(subPath, request, env, false);
    }

    // Legacy JSON API Mode (used by mc-panel-ui GitHub Pages when SECRET_PATH is unset)
    return handleApi(pathname, request, env, true);
  },
};
