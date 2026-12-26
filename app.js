(() => {
  "use strict";

  const DEFAULT_REPO = "kiliopbdalrhman-coder/minecraft-paper-26.2";
  const STORAGE_KEY = "mc_codespace_launcher_cfg_v1";

  // Optional static defaults when hosting on GitHub Pages with a Cloudflare Worker.
  // NEVER place a GitHub Token here!
  const SITE_DEFAULTS = {
    mode: "demo", // "worker" | "token" | "demo"
    workerUrl: "",
    serverIp: "",
    repo: DEFAULT_REPO,
    pin: "",
    token: "",
  };

  let config = loadConfig();
  let currentState = "sleeping"; // sleeping | starting | online | stopping | error
  let activeCodespaceName = null;
  let pollTimer = null;
  let bootTimer = null;
  let bootStartedAt = null;
  let toastTimer = null;
  let demoTimers = [];

  const el = {
    brandRepo: document.getElementById("brandRepo"),
    statusBadge: document.getElementById("statusBadge"),
    statusText: document.getElementById("statusText"),
    modeNotice: document.getElementById("modeNotice"),
    noticeConfigBtn: document.getElementById("noticeConfigBtn"),
    ipDisplay: document.getElementById("ipDisplay"),
    copyIpBtn: document.getElementById("copyIpBtn"),
    copyIpText: document.getElementById("copyIpText"),
    startBtn: document.getElementById("startBtn"),
    startBtnText: document.getElementById("startBtnText"),
    stopBtn: document.getElementById("stopBtn"),
    refreshBtn: document.getElementById("refreshBtn"),
    progressWrap: document.getElementById("progressWrap"),
    progressLabel: document.getElementById("progressLabel"),
    progressTimer: document.getElementById("progressTimer"),
    progressFill: document.getElementById("progressFill"),
    playersValue: document.getElementById("playersValue"),
    lastCheckedValue: document.getElementById("lastCheckedValue"),
    guideSection: document.getElementById("guideSection"),
    guideToggle: document.getElementById("guideToggle"),
    settingsModal: document.getElementById("settingsModal"),
    openSettingsBtn: document.getElementById("openSettingsBtn"),
    closeSettingsBtn: document.getElementById("closeSettingsBtn"),
    saveSettingsBtn: document.getElementById("saveSettingsBtn"),
    resetSettingsBtn: document.getElementById("resetSettingsBtn"),
    cfgIp: document.getElementById("cfgIp"),
    cfgWorkerUrl: document.getElementById("cfgWorkerUrl"),
    cfgPin: document.getElementById("cfgPin"),
    cfgRepo: document.getElementById("cfgRepo"),
    cfgToken: document.getElementById("cfgToken"),
    errorBanner: document.getElementById("errorBanner"),
    toast: document.getElementById("toast"),
  };

  function showErrorBanner(msg) {
    if (!el.errorBanner) return;
    if (!msg) {
      el.errorBanner.style.display = "none";
      el.errorBanner.textContent = "";
      return;
    }
    el.errorBanner.style.display = "block";
    el.errorBanner.textContent = msg;
  }

  function cleanToken(raw) {
    return String(raw || "")
      .trim()
      .replace(/^["']|["']$/g, "")
      .replace(/^(Bearer|token)\s+/i, "")
      .replace(/\s+/g, "");
  }

  function cleanRepo(raw) {
    let s = String(raw || "").trim();
    s = s.replace(/^https?:\/\/(www\.)?github\.com\//i, "");
    s = s.replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
    if (!s) return DEFAULT_REPO;
    if (!s.includes("/")) return `kiliopbdalrhman-coder/${s}`;
    return s;
  }

  function loadConfig() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      return { ...SITE_DEFAULTS, ...saved };
    } catch {
      return { ...SITE_DEFAULTS };
    }
  }

  function saveConfig(next) {
    config = { ...next };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  }

  function showToast(message, isError = false) {
    el.toast.textContent = message;
    el.toast.classList.toggle("error", isError);
    el.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove("show"), 3200);
  }

  function formatTimeNow() {
    const d = new Date();
    return d.toLocaleTimeString("en-GB", { hour12: false });
  }

  function formatDuration(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function mapGithubState(raw) {
    const s = String(raw || "").toLowerCase();
    if (s === "available") return "online";
    if (s === "starting" || s === "rebuilding" || s === "provisioning" || s === "queued") return "starting";
    if (s === "stopping" || s === "shuttingdown") return "stopping";
    return "sleeping";
  }

  function setStatusUI(state, customLabel) {
    currentState = state;
    el.statusBadge.dataset.state = state;

    const labels = {
      sleeping: "نائم (متوقف)",
      starting: "جاري التشغيل...",
      online: "شغال ومتاح",
      stopping: "جاري الإيقاف...",
      missing: "لا يوجد Codespace بعد",
      error: "تعذر الاتصال",
    };
    el.statusText.textContent = customLabel || labels[state] || state;

    el.startBtn.classList.remove("is-online", "is-starting");

    if (state === "online") {
      el.startBtn.disabled = true;
      el.startBtn.classList.add("is-online");
      el.startBtn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20 6 9 17l-5-5" />
        </svg>
        <span>السيرفر شغال — انسخ الـ IP وادخل</span>`;
      el.stopBtn.hidden = false;
      el.stopBtn.disabled = false;
      stopBootTimer();
    } else if (state === "starting") {
      el.startBtn.disabled = true;
      el.startBtn.classList.add("is-starting");
      el.startBtn.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>جاري إيقاظ السيرفر...</span>`;
      el.stopBtn.hidden = true;
      startBootTimer("جاري تشغيل الـ Codespace وسيرفر ماينكرافت...");
    } else if (state === "stopping") {
      el.startBtn.disabled = true;
      el.startBtn.classList.add("is-starting");
      el.startBtn.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>جاري حفظ العالم وإدخاله للنوم...</span>`;
      el.stopBtn.hidden = true;
      startBootTimer("جاري إيقاف السيرفر بأمان...");
    } else if (state === "missing") {
      el.startBtn.disabled = false;
      el.startBtn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
        <span>إنشاء Codespace وتشغيل السيرفر</span>`;
      el.stopBtn.hidden = true;
      stopBootTimer();
      el.playersValue.textContent = "—";
    } else {
      el.startBtn.disabled = false;
      el.startBtn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <polygon points="6,4 20,12 6,20" />
        </svg>
        <span>شغّل السيرفر الآن</span>`;
      el.stopBtn.hidden = true;
      stopBootTimer();
      el.playersValue.textContent = "—";
    }
  }

  function startBootTimer(label) {
    el.progressLabel.textContent = label;
    el.progressWrap.classList.add("visible");
    if (!bootStartedAt) bootStartedAt = Date.now();
    clearInterval(bootTimer);
    const tick = () => {
      const elapsed = Math.floor((Date.now() - bootStartedAt) / 1000);
      el.progressTimer.textContent = formatDuration(elapsed);
      const pct = Math.min(92, 12 + elapsed * 1.15);
      el.progressFill.style.width = `${pct}%`;
    };
    tick();
    bootTimer = setInterval(tick, 1000);
  }

  function stopBootTimer() {
    clearInterval(bootTimer);
    bootTimer = null;
    bootStartedAt = null;
    el.progressWrap.classList.remove("visible");
    el.progressFill.style.width = "12%";
  }

  function renderMeta() {
    const repoShort = (config.repo || DEFAULT_REPO).split("/").pop() || "minecraft-paper-26.2";
    el.brandRepo.textContent = repoShort;

    const ipText = config.serverIp?.trim()
      ? config.serverIp.trim()
      : config.mode === "demo"
      ? "demo-server.joinmc.link"
      : "ضع الـ IP من الإعدادات";
    el.ipDisplay.textContent = ipText;

    el.modeNotice.classList.toggle("hidden", config.mode !== "demo");
  }

  async function fetchLivePlayers(ip) {
    if (!ip || ip.includes("demo-server")) {
      el.playersValue.textContent = config.mode === "demo" && currentState === "online" ? "0 / 20" : "—";
      if (config.mode !== "demo" && currentState === "online") {
        el.statusText.textContent = "الـ Codespace شغال (أضف الـ IP لفحص ماينكرافت)";
      }
      return;
    }
    try {
      const res = await fetch(`https://api.mcsrvstat.us/3/${encodeURIComponent(ip)}`);
      if (!res.ok) return;
      const data = await res.json();
      if (currentState !== "online") return;
      if (data.online) {
        el.statusBadge.dataset.state = "online";
        el.statusText.textContent = "السيرفر شغال ومتاح";
        el.playersValue.textContent = `${data.players?.online ?? 0} / ${data.players?.max ?? 20}`;
      } else {
        el.statusBadge.dataset.state = "starting";
        el.statusText.textContent = "الـ Codespace شغال — ماينكرافت مقفول";
        el.playersValue.textContent = "مقفول / يقلع";
        el.startBtn.innerHTML = `<span>الـ Codespace شغال — ماينكرافت ما يردش</span>`;
      }
    } catch {
      el.playersValue.textContent = "—";
    }
  }

  // --- API Providers ---

  async function workerRequest(path, method = "GET") {
    const base = config.workerUrl.trim().replace(/\/+$/, "");
    if (!base) throw new Error("أضف رابط Cloudflare Worker في الإعدادات.");
    const headers = { "Content-Type": "application/json" };
    if (config.pin) headers["X-Access-Pin"] = config.pin;
    const resp = await fetch(`${base}${path}`, {
      method,
      headers,
      body: method === "POST" ? JSON.stringify({ pin: config.pin || "" }) : undefined,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `خطأ HTTP ${resp.status}`);
    return data;
  }

  async function githubRequest(path, method = "GET", body = undefined) {
    if (!config.token) throw new Error("أضف GitHub Token في الإعدادات.");
    const headers = {
      Authorization: `Bearer ${config.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const resp = await fetch(`https://api.github.com${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err = new Error(data.message || `خطأ GitHub HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  async function resolveOwnerCodespace() {
    const target = (config.repo || DEFAULT_REPO).trim();
    const targetLower = target.toLowerCase();

    // 1. First query the repository-scoped endpoint (best match for fine-grained PATs).
    let repoErr = null;
    try {
      const repoData = await githubRequest(`/repos/${target}/codespaces?per_page=30`);
      const repoMatches = (repoData.codespaces || []).sort(
        (a, b) => new Date(b.last_used_at || b.created_at) - new Date(a.last_used_at || a.created_at)
      );
      if (repoMatches.length) {
        activeCodespaceName = repoMatches[0].name;
        return repoMatches[0];
      }
    } catch (err) {
      repoErr = err;
    }

    // 2. Fallback: check /user/codespaces to match case-insensitively or show other repos found.
    try {
      const allData = await githubRequest("/user/codespaces?per_page=30");
      const allList = allData.codespaces || [];
      const matches = allList
        .filter((c) => (c.repository?.full_name || "").toLowerCase() === targetLower)
        .sort((a, b) => new Date(b.last_used_at || b.created_at) - new Date(a.last_used_at || a.created_at));
      if (matches.length) {
        activeCodespaceName = matches[0].name;
        return matches[0];
      }
      if (allList.length > 0) {
        const otherRepos = [...new Set(allList.map((c) => c.repository?.full_name || c.name))].join("، ");
        const err = new Error(`ما كاينش Codespace لـ ${target}. الموجود في حسابك: ${otherRepos}`);
        err.code = "OTHER_REPO_EXISTS";
        throw err;
      }
    } catch (err) {
      if (err.code === "OTHER_REPO_EXISTS") throw err;
      if (repoErr) throw repoErr;
      throw err;
    }

    if (repoErr && (repoErr.status === 403 || repoErr.status === 401)) {
      throw repoErr;
    }

    const notFoundErr = new Error(`ما كاينش أي Codespace بعد لمشروع ${target} — اضغط الزر الأخضر لإنشائه وتشغيله تلقائياً.`);
    notFoundErr.code = "NO_CODESPACE";
    throw notFoundErr;
  }

  async function refreshStatus({ silent = false } = {}) {
    if (config.mode === "demo") {
      el.lastCheckedValue.textContent = formatTimeNow();
      return;
    }

    try {
      let info;
      if (config.mode === "worker") {
        info = await workerRequest("/api/status", "GET");
        if (info.serverIp && !config.serverIp) {
          config.serverIp = info.serverIp;
          renderMeta();
        }
      } else {
        info = await resolveOwnerCodespace();
      }

      const mapped = mapGithubState(info.state);
      setStatusUI(mapped);
      el.lastCheckedValue.textContent = formatTimeNow();

      if (mapped === "online") {
        fetchLivePlayers(config.serverIp);
      }

      if (mapped === "starting" || mapped === "stopping") {
        schedulePoll(5000);
      } else {
        schedulePoll(20000);
      }
    } catch (err) {
      el.lastCheckedValue.textContent = formatTimeNow();
      if (err.code === "NO_CODESPACE") {
        activeCodespaceName = null;
        setStatusUI("missing", "لا يوجد Codespace بعد");
        if (!silent) showToast("التوكن شغال ✅ — اضغط الزر الأخضر لإنشاء السيرفر وتشغيله!");
        return;
      }
      setStatusUI("error");
      if (!silent) showToast(err.message || "تعذر جلب حالة السيرفر", true);
    }
  }

  function schedulePoll(ms) {
    clearTimeout(pollTimer);
    if (config.mode === "demo") return;
    pollTimer = setTimeout(() => refreshStatus({ silent: true }), ms);
  }

  function clearDemoTimers() {
    demoTimers.forEach((t) => clearTimeout(t));
    demoTimers = [];
  }

  async function handleStart() {
    if (config.mode === "demo") {
      clearDemoTimers();
      setStatusUI("starting");
      el.lastCheckedValue.textContent = formatTimeNow();
      showToast("محاكاة: تم إرسال أمر إيقاظ السيرفر");
      demoTimers.push(
        setTimeout(() => {
          setStatusUI("online");
          el.playersValue.textContent = "0 / 20";
          el.lastCheckedValue.textContent = formatTimeNow();
          showToast("السيرفر شغال الآن (تجربة)");
        }, 4500)
      );
      return;
    }

    try {
      const wasMissing = currentState === "missing";
      setStatusUI("starting");
      if (config.mode === "worker") {
        await workerRequest("/api/start", "POST");
      } else {
        if (wasMissing) {
          const target = cleanRepo(config.repo);
          const created = await githubRequest(`/repos/${target}/codespaces`, "POST", { ref: "main" });
          activeCodespaceName = created.name || null;
          showToast("تم إنشاء Codespace جديد! جاري تجهيز وتشغيل السيرفر...");
          schedulePoll(5000);
          return;
        }
        if (!activeCodespaceName) {
          try {
            await resolveOwnerCodespace();
          } catch (lookupErr) {
            if (lookupErr.code === "NO_CODESPACE") {
              const target = cleanRepo(config.repo);
              const created = await githubRequest(`/repos/${target}/codespaces`, "POST", { ref: "main" });
              activeCodespaceName = created.name || null;
              showToast("تم إنشاء Codespace جديد! جاري تجهيز وتشغيل السيرفر...");
              schedulePoll(5000);
              return;
            }
            throw lookupErr;
          }
        }
        await githubRequest(`/user/codespaces/${encodeURIComponent(activeCodespaceName)}/start`, "POST");
      }
      showToast("تم إرسال أمر تشغيل السيرفر!");
      schedulePoll(4000);
    } catch (err) {
      setStatusUI(err.code === "NO_CODESPACE" ? "missing" : "sleeping");
      showToast(err.message || "فشل تشغيل السيرفر", true);
    }
  }

  async function handleStop() {
    if (config.mode === "demo") {
      clearDemoTimers();
      setStatusUI("stopping");
      showToast("محاكاة: جاري حفظ العالم وإدخاله في وضع النوم");
      demoTimers.push(
        setTimeout(() => {
          setStatusUI("sleeping");
          el.lastCheckedValue.textContent = formatTimeNow();
          showToast("دخل السيرفر وضع النوم");
        }, 2500)
      );
      return;
    }

    try {
      setStatusUI("stopping");
      if (config.mode === "worker") {
        await workerRequest("/api/stop", "POST");
      } else {
        if (!activeCodespaceName) await resolveOwnerCodespace();
        await githubRequest(`/user/codespaces/${encodeURIComponent(activeCodespaceName)}/stop`, "POST");
      }
      showToast("تم إرسال أمر إيقاف السيرفر!");
      schedulePoll(4000);
    } catch (err) {
      setStatusUI("online");
      showToast(err.message || "فشل إيقاف السيرفر", true);
    }
  }

  async function handleCopyIp() {
    const ip = el.ipDisplay.textContent.trim();
    if (!ip || ip.startsWith("ضع الـ IP")) {
      openSettings();
      showToast("أضف عنوان السيرفر أولاً");
      return;
    }
    try {
      await navigator.clipboard.writeText(ip);
      el.copyIpBtn.classList.add("copied");
      el.copyIpText.textContent = "تم النسخ!";
      showToast(`تم نسخ العنوان: ${ip}`);
      setTimeout(() => {
        el.copyIpBtn.classList.remove("copied");
        el.copyIpText.textContent = "نسخ الـ IP";
      }, 2000);
    } catch {
      showToast("ما قدرناش ننسخ تلقائياً — انسخو يدوياً", true);
    }
  }

  // --- Settings modal ---

  let selectedModalMode = config.mode;

  function setModalMode(mode) {
    selectedModalMode = mode;
    document.querySelectorAll(".mode-tab").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.mode === mode);
    });
    document.querySelectorAll(".mode-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.dataset.panel === mode);
    });
  }

  function openSettings() {
    el.cfgIp.value = config.serverIp || "";
    el.cfgWorkerUrl.value = config.workerUrl || "";
    el.cfgPin.value = config.pin || "";
    el.cfgRepo.value = config.repo || DEFAULT_REPO;
    el.cfgToken.value = config.token || "";
    setModalMode(config.mode || "demo");
    el.settingsModal.classList.add("open");
  }

  function closeSettings() {
    el.settingsModal.classList.remove("open");
  }

  function handleSaveSettings() {
    clearDemoTimers();
    const next = {
      mode: selectedModalMode,
      serverIp: el.cfgIp.value.trim(),
      workerUrl: el.cfgWorkerUrl.value.trim(),
      pin: el.cfgPin.value.trim(),
      repo: cleanRepo(el.cfgRepo.value),
      token: cleanToken(el.cfgToken.value),
    };

    if (next.mode === "worker" && !next.workerUrl) {
      showToast("ضع رابط Cloudflare Worker أولاً", true);
      return;
    }
    if (next.mode === "token" && !next.token) {
      showToast("ضع GitHub Token أولاً", true);
      return;
    }

    activeCodespaceName = null;
    saveConfig(next);
    renderMeta();
    closeSettings();
    showToast("تم حفظ الإعدادات");
    refreshStatus();
  }

  function handleResetSettings() {
    clearDemoTimers();
    clearTimeout(pollTimer);
    activeCodespaceName = null;
    localStorage.removeItem(STORAGE_KEY);
    config = { ...SITE_DEFAULTS };
    setStatusUI("sleeping");
    renderMeta();
    closeSettings();
    showToast("تمت إعادة الضبط إلى وضع التجربة");
  }

  // --- Wire events ---

  el.startBtn.addEventListener("click", handleStart);
  el.stopBtn.addEventListener("click", handleStop);
  el.copyIpBtn.addEventListener("click", handleCopyIp);
  el.refreshBtn.addEventListener("click", () => {
    refreshStatus();
    if (config.mode === "demo") showToast("تم تحديث الحالة (وضع التجربة)");
  });
  el.openSettingsBtn.addEventListener("click", openSettings);
  el.noticeConfigBtn.addEventListener("click", openSettings);
  el.closeSettingsBtn.addEventListener("click", closeSettings);
  el.saveSettingsBtn.addEventListener("click", handleSaveSettings);
  el.resetSettingsBtn.addEventListener("click", handleResetSettings);

  el.settingsModal.addEventListener("click", (e) => {
    if (e.target === el.settingsModal) closeSettings();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && el.settingsModal.classList.contains("open")) {
      closeSettings();
    }
  });

  document.querySelectorAll(".mode-tab").forEach((tab) => {
    tab.addEventListener("click", () => setModalMode(tab.dataset.mode));
  });

  el.guideToggle.addEventListener("click", () => {
    const isOpen = el.guideSection.dataset.open === "true";
    el.guideSection.dataset.open = String(!isOpen);
    el.guideToggle.setAttribute("aria-expanded", String(!isOpen));
  });

  // --- Init ---
  renderMeta();
  setStatusUI("sleeping");
  el.lastCheckedValue.textContent = formatTimeNow();
  if (config.mode !== "demo") {
    refreshStatus({ silent: true });
  }
})();
