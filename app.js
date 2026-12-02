(() => {
  "use strict";

  // ======================================================================
  // Réglages
  // ======================================================================

  // Adresse du serveur proxy (Render). Peut aussi être réglée avec le bouton ⚙.
  const DEFAULT_SERVER = "wss://navigateur-proxy-eu.onrender.com/"; // Render, région Francfort
  // Anciennes adresses du serveur : remplacées automatiquement par la nouvelle
  const OLD_SERVERS = ["wss://navigateur-proxy.onrender.com/"];

  // Sites qui refusent d'être affichés dans une autre page (utilisé seulement sans serveur proxy)
  const BLOCKED = [
    "facebook.com", "instagram.com", "twitter.com", "x.com", "tiktok.com", "reddit.com",
    "github.com", "linkedin.com", "amazon.", "netflix.com", "discord.com", "chatgpt.com",
    "openai.com", "claude.ai", "twitch.tv", "pinterest.", "spotify.com", "whatsapp.com",
    "microsoft.com", "live.com", "outlook.com", "apple.com", "bing.com", "duckduckgo.com",
    "yahoo.com", "leboncoin.fr", "lemonde.fr", "stackoverflow.com", "snapchat.com", "google."
  ];

  // Moteurs de recherche. "frame: true" = accepte l'affichage intégré même sans proxy.
  const ENGINES = {
    bing: { name: "Bing", frame: true, url: q => "https://www.bing.com/search?setlang=fr&cc=FR&q=" + encodeURIComponent(q) },
    google: { name: "Google", frame: false, url: q => "https://www.google.com/search?hl=fr&q=" + encodeURIComponent(q) },
    duckduckgo: { name: "DuckDuckGo", frame: false, url: q => "https://duckduckgo.com/?kl=fr-fr&q=" + encodeURIComponent(q) },
    images: { name: "Images", frame: true, url: q => "https://www.bing.com/images/search?setlang=fr&cc=FR&q=" + encodeURIComponent(q) },
    swisscows: { name: "Swisscows", frame: true, url: q => "https://swisscows.com/fr/web?query=" + encodeURIComponent(q) },
    wiki: { name: "Wikipédia", frame: true, url: q => "https://fr.wikipedia.org/w/index.php?search=" + encodeURIComponent(q) },
  };

  const DEFAULT_SHORTCUTS = [
    { name: "Wikipédia", url: "https://fr.wikipedia.org/" },
    { name: "Wiktionnaire", url: "https://fr.wiktionary.org/" },
    { name: "OpenStreetMap", url: "https://www.openstreetmap.org/export/embed.html?bbox=-5.5,41.2,9.8,51.2&layer=mapnik" },
    { name: "Internet Archive", url: "https://archive.org/" },
    { name: "Wikimedia Commons", url: "https://commons.wikimedia.org/" },
  ];

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} }
  };
  let shortcuts = store.get("nav.shortcuts", DEFAULT_SHORTCUTS).filter(s => !/[?&]igu=1/.test(s.url));
  let engine = store.get("nav.engine", "bing");
  if (!ENGINES[engine]) engine = "bing";
  let serverUrl = store.get("nav.server", DEFAULT_SERVER);
  if (OLD_SERVERS.includes(serverUrl)) { serverUrl = DEFAULT_SERVER; store.set("nav.server", serverUrl); }
  const SEARCH = "about:search?q=";
  const SW_VERSION = "9";
  const BASE = location.pathname.replace(/[^/]*$/, "");

  const $ = s => document.querySelector(s);
  const tabsEl = $("#tabs"), viewsEl = $("#views"), urlInput = $("#url");
  let tabs = [], activeId = null, nextId = 1;

  // ======================================================================
  // Proxy (Scramjet + serveur Wisp)
  // ======================================================================
  const proxy = { on: false, controller: null, transport: null, root: "", error: "", step: "" };

  function toWss(u) {
    u = (u || "").trim();
    if (!u) return "";
    if (!/^[a-z]+:\/\//i.test(u)) u = "https://" + u;
    const url = new URL(u);
    url.protocol = url.protocol === "http:" || url.protocol === "ws:" ? "ws:" : "wss:";
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return url.toString();
  }
  const toHttp = w => w.replace(/^ws/, "http");

  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = src; s.onload = res; s.onerror = () => rej(new Error("Chargement impossible : " + src));
      document.head.appendChild(s);
    });
  }

  // Enveloppe le transport : si la connexion au serveur se coupe (veille, redémarrage, réseau),
  // on recrée la connexion et on relance la requête une fois.
  const errText = e => String(e && (e.message || e));
  // La connexion avec le serveur proxy lui-même est perdue (veille, redémarrage, réseau coupé)
  const isLinkError = e => /MuxTaskEnded|MuxMessageFailedTo|Multiplexor task ended|WsImplSocketClosed|WsImplError|websocket closed|WispTransportClosed|Wisp transport already closed|WebSocketConnectFailed/i.test(errText(e));
  // Erreur définitive (adresse inexistante, site bloqué…) : inutile de réessayer
  const isDefinitiveError = e => /ServerStreamUnreachable|ServerStreamBlockedAddress|ServerStreamInvalidInfo|ServerStreamConnectionRefused|InvalidDnsName|InvalidUrl|NoUrlHost|NoUrlPort/i.test(errText(e));
  // Le site distant a fermé la connexion sans traiter la requête (HTTP/2 GoAway, connexion refusée…) :
  // on peut la renvoyer sans risque, même pour un envoi de formulaire.
  const isNotProcessedError = e => /GoAway|REFUSED_STREAM|Error\(Connect|tls handshake|ChannelClosed/i.test(errText(e));
  // Coupure pendant l'échange : on ne renvoie que les requêtes sans effet (GET, HEAD, OPTIONS).
  const isTransientError = e => isNotProcessedError(e) || /IncompleteMessage|connection closed|connection reset|ConnectionReset|broken pipe|UnexpectedEof|SendRequest/i.test(errText(e));
  const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];
  class ResilientTransport {
    constructor(make) { this.make = make; this.inner = make(); this.ready = false; this.resetting = null; }
    async init() { await this.inner.init(); this.ready = true; }
    async reset(failed) {
      if (this.inner !== failed) return;           // déjà reconnecté par une autre requête
      if (!this.resetting) {
        this.resetting = (async () => {
          const t = this.make();
          await t.init();
          this.inner = t;
          console.warn("Connexion au serveur proxy relancée");
        })().finally(() => { this.resetting = null; });
      }
      await this.resetting;
    }
    async request(remote, method, body, headers, signal) {
      // Le corps doit pouvoir être renvoyé en cas de nouvel essai
      if (body != null && typeof body !== "string" && !(body instanceof ArrayBuffer) && !ArrayBuffer.isView(body)) {
        body = await new Response(body).arrayBuffer();
      }
      const safe = SAFE_METHODS.includes(String(method).toUpperCase());
      for (let attempt = 0; ; attempt++) {
        const inner = this.inner;
        try {
          return await inner.request(remote, method, body, headers, signal);
        } catch (e) {
          if (signal?.aborted || attempt >= 2 || isDefinitiveError(e)) throw e;
          if (isLinkError(e)) { await this.reset(inner); continue; }
          if (isNotProcessedError(e) || (safe && isTransientError(e))) {
            console.warn("Nouvel essai après une coupure :", String(remote).slice(0, 100), errText(e).slice(0, 120));
            await new Promise(r => setTimeout(r, attempt ? 700 : 150));
            continue;
          }
          throw e;
        }
      }
    }
    connect(...args) {
      const inner = this.inner;
      const onerror = args[6];
      args[6] = (err) => { if (isLinkError(err)) this.reset(inner).catch(() => {}); onerror(err); };
      return inner.connect(...args);
    }
  }

  async function initProxy() {
    if (!serverUrl) return false;
    if (!("serviceWorker" in navigator)) { toast("Ton navigateur ne gère pas le mode proxy"); return false; }
    try {
      const wss = toWss(serverUrl);
      // Réveille le serveur Render s'il dort (offre gratuite)
      fetch(toHttp(wss), { mode: "no-cors", cache: "no-store" }).catch(() => {});
      proxy.step = "chargement du moteur";
      if (!window.$scramjet) await loadScript(BASE + "scramjet/scramjet.js?v=" + SW_VERSION);
      if (!window.$scramjetController) await loadScript(BASE + "controller/controller.api.js?v=" + SW_VERSION);
      proxy.step = "installation du service worker";
      // Installe le service worker (remplace l'ancien moteur s'il y en avait un) et attend qu'il soit actif
      const swUrl = new URL(BASE + "sw.js?v=" + SW_VERSION, location.href).href;
      const reg = await navigator.serviceWorker.register(swUrl, { scope: BASE });
      const t0 = Date.now();
      while (!(reg.active && reg.active.scriptURL === swUrl)) {
        if (Date.now() - t0 > 30000) throw new Error("Le service worker ne s'active pas (" + (reg.installing ? "installation" : reg.waiting ? "en attente" : "inconnu") + ")");
        await new Promise(r => setTimeout(r, 100));
      }
      const sw = reg.active;
      proxy.step = "préparation de la connexion";
      const { default: EpoxyTransport } = await import(BASE + "epoxy/index.mjs?v=" + SW_VERSION);
      const transport = new ResilientTransport(() => new EpoxyTransport({ wisp: wss }));
      await transport.init();
      const controller = new $scramjetController.Controller({
        serviceworker: sw,
        transport,
        config: {
          prefix: BASE + "~/sj/",
          scramjetPath: BASE + "scramjet/scramjet.js?v=" + SW_VERSION,
          injectPath: BASE + "controller/controller.inject.js?v=" + SW_VERSION,
          wasmPath: BASE + "scramjet/scramjet.wasm?v=" + SW_VERSION,
        },
      });
      proxy.step = "démarrage du moteur";
      await Promise.race([
        controller.wait(),
        new Promise((_, rej) => setTimeout(() => rej(new Error("Le moteur proxy ne répond pas")), 30000)),
      ]);
      proxy.controller = controller;
      proxy.transport = transport;
      proxy.root = location.origin + controller.prefix;
      proxy.on = true;
      window.navigateurDebug = proxy;
      return true;
    } catch (e) {
      console.error(e);
      proxy.error = `${proxy.step} : ${e && (e.message || e)}`;
      toast("Le mode proxy n'a pas pu démarrer");
      return false;
    }
  }

  // Retrouve la vraie adresse à partir d'une adresse passée par le proxy
  // (forme : <origine>/navigateur/~/sj/<id contrôleur>/<id cadre>/<adresse encodée>)
  function realUrl(u, base) {
    if (!u) return null;
    try {
      const abs = new URL(u, base || undefined).href;
      if (proxy.on && abs.startsWith(proxy.root)) {
        const rest = abs.slice(proxy.root.length).replace(/^[^/]*\//, "");
        return cleanUrl(decodeURIComponent(rest));
      }
      if (abs.startsWith(location.origin + BASE) && base) return new URL(abs.slice(location.origin.length), base).href;
      return abs;
    } catch { return null; }
  }

  // Retire les paramètres internes ajoutés par Scramjet ($io, $rfs…)
  function cleanUrl(u) {
    try {
      const url = new URL(u);
      for (const k of [...url.searchParams.keys()]) if (k.startsWith("$")) url.searchParams.delete(k);
      let out = url.href;
      if (!url.search) out = out.replace("?#", "#").replace(/\?$/, "");
      return out;
    } catch { return u; }
  }

  const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // Page d'erreur affichée dans l'onglet quand un site n'a pas pu être chargé
  function errorPage(url, detail) {
    let why = "Le site n'a pas répondu correctement à travers le proxy.";
    if (/ServerStreamUnreachable|ServerStreamInvalidInfo|InvalidDnsName|WispCloseReason\(Unexpected\)|Unexpectedly closed|ENOTFOUND/i.test(detail))
      why = "Ce site est injoignable depuis ton serveur proxy : soit l'adresse n'existe pas (vérifie l'orthographe), soit le site refuse les connexions qui viennent du serveur.";
    else if (/ServerStreamBlockedAddress/i.test(detail)) why = "Ton serveur proxy refuse cette adresse (seuls les sites web normaux sont autorisés).";
    else if (/ServerStreamConnectionRefused/i.test(detail)) why = "Le site a refusé la connexion.";
    else if (/TimedOut|timed out/i.test(detail)) why = "Le site met trop de temps à répondre. Réessaie dans un instant.";
    else if (/Throttled/i.test(detail)) why = "Trop de connexions en même temps. Réessaie dans quelques secondes.";
    else if (isLinkError(detail)) why = "La connexion avec ton serveur proxy s'est coupée (il était peut-être en veille). Réessaie dans quelques secondes.";
    else if (/GoAway|connection closed|reset|IncompleteMessage|UnexpectedEof|tls/i.test(detail)) why = "Le site a coupé la connexion. Réessaie : ça marche souvent au deuxième essai.";
    else if (/PROTOCOL_ERROR/i.test(detail)) why = "Le site a refusé la connexion venant du proxy.";
    return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Page indisponible</title>
<style>body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#0f1115;color:#e8eaf0;display:flex;justify-content:center;padding:12vh 20px}
.box{max-width:560px;text-align:center}.big{font-size:52px}h1{font-size:22px;margin:10px 0}p{color:#8b93a7;line-height:1.5}
.u{color:#6c8cff;word-break:break-all}button{font:inherit;border:1px solid #2a2f3a;background:#1f232c;color:#e8eaf0;padding:10px 18px;border-radius:999px;cursor:pointer;margin:6px;font-weight:600}
button.p{background:#6c8cff;border-color:#6c8cff;color:#fff}details{margin-top:24px;text-align:left;color:#8b93a7;font-size:12px}pre{white-space:pre-wrap;word-break:break-all;background:#171a21;padding:10px;border-radius:8px}</style></head>
<body><div class="box"><div class="big">😕</div><h1>Impossible de charger cette page</h1><p class="u">${esc(url)}</p><p>${esc(why)}</p>
<button class="p" onclick="location.reload()">Réessayer</button><button onclick="parent.__navOpenReal&&parent.__navOpenReal(${esc(JSON.stringify(url))})">Ouvrir dans un vrai onglet</button>
<details><summary>Détails techniques</summary><pre>${esc(detail)}</pre></details></div></body></html>`;
  }
  window.__navOpenReal = u => { if (/^https?:/.test(u)) window.open(u, "_blank", "noopener"); };

  // Charge une adresse dans le cadre proxy d'un onglet
  function proxyGo(tab, url) {
    if (!tab.sj) {
      const iframe = makeFrame();
      tab.sj = proxy.controller.createFrame(iframe);
      tab.frame = iframe;
      try {
        $scramjet.Tap.tap(tab.sj.hooks.error.request, (ctx, props) => {
          const d = ctx.rawrequest.destination;
          if (d !== "document" && d !== "iframe") return;
          props.setResponse = {
            body: errorPage(realUrl(ctx.rawrequest.rawUrl) || "", errText(ctx.error)),
            headers: [["content-type", "text/html; charset=utf-8"]],
            status: 502,
            statusText: "Bad Gateway",
          };
        });
      } catch (e) { console.warn("Page d'erreur personnalisée indisponible", e); }
    }
    tab.sj.go(url);
  }

  function updateStatus() {
    const dot = $("#status");
    dot.className = proxy.on ? "on" : serverUrl ? "err" : "";
    dot.title = proxy.on ? "Mode proxy actif : tout reste dans le navigateur"
      : serverUrl ? "Serveur proxy injoignable" : "Mode simple (sans serveur proxy)";
  }

  // ======================================================================
  // Utilitaires
  // ======================================================================
  function toast(msg) {
    const t = $("#toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2600);
  }
  const host = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
  const favicon = u => `https://www.google.com/s2/favicons?sz=64&domain=${encodeURIComponent(host(u))}`;

  // Transforme ce que tape l'utilisateur en adresse
  function normalize(input) {
    let s = input.trim();
    if (!s) return null;
    if (/^https?:\/\//i.test(s)) return fixUrl(s);
    const looksLikeUrl = !/\s/.test(s) && (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(s) || /^localhost(:\d+)?/.test(s));
    if (looksLikeUrl) return fixUrl("https://" + s);
    if (proxy.on && engine !== "bing") return ENGINES[engine].url(s);
    return SEARCH + encodeURIComponent(s);
  }

  function fixUrl(u) {
    try {
      const url = new URL(u);
      const h = url.hostname.replace(/^www\./, "");
      // Sans proxy, Google refuse l'affichage intégré : on passe par notre page de recherche
      if (!proxy.on && /^google\.[a-z.]+$/.test(h)) {
        const q = url.searchParams.get("q");
        if (q) return SEARCH + encodeURIComponent(q);
        if (url.pathname === "/" || url.pathname === "/webhp") return "about:home";
      }
      // Sans proxy, YouTube passe par le lecteur intégrable
      if (!proxy.on) {
        if (h === "youtube.com" || h === "m.youtube.com") {
          const v = url.searchParams.get("v");
          if (v) return `https://www.youtube.com/embed/${encodeURIComponent(v)}?autoplay=1`;
          const m = url.pathname.match(/^\/shorts\/([\w-]+)/);
          if (m) return `https://www.youtube.com/embed/${m[1]}?autoplay=1`;
        }
        if (h === "youtu.be") return `https://www.youtube.com/embed/${url.pathname.slice(1)}?autoplay=1`;
      }
      return url.toString();
    } catch { return u; }
  }

  function isBlocked(u) {
    if (proxy.on) return false;
    const h = host(u);
    if (!h) return false;
    if (/^youtube\.com$/.test(h) && !/\/embed\//.test(u)) return true;
    return BLOCKED.some(b => b.endsWith(".") ? h.includes(b) : (h === b || h.endsWith("." + b)));
  }

  // ======================================================================
  // Onglets
  // ======================================================================
  function createTab(url, { background = false } = {}) {
    const id = nextId++;
    const tabEl = document.createElement("div");
    tabEl.className = "tab";
    tabEl.innerHTML = `<img class="fav" alt=""><span class="title"></span><button class="close" title="Fermer">×</button>`;
    tabEl.addEventListener("click", e => { if (!e.target.closest(".close")) activate(id); });
    tabEl.addEventListener("auxclick", e => { if (e.button === 1) closeTab(id); });
    tabEl.querySelector(".close").addEventListener("click", () => closeTab(id));
    tabsEl.appendChild(tabEl);

    const view = document.createElement("div");
    view.className = "view";
    viewsEl.appendChild(view);

    const tab = { id, tabEl, view, history: [], index: -1, title: "", frame: null };
    tabs.push(tab);
    if (!background || activeId === null) activate(id);
    navigate(tab, url || "about:home");
    return tab;
  }

  function activate(id) {
    activeId = id;
    tabs.forEach(t => {
      t.tabEl.classList.toggle("active", t.id === id);
      t.view.classList.toggle("active", t.id === id);
    });
    const t = current();
    if (t) { t.tabEl.scrollIntoView({ block: "nearest", inline: "nearest" }); updateChrome(t); }
  }

  function closeTab(id) {
    const i = tabs.findIndex(t => t.id === id);
    if (i < 0) return;
    const [t] = tabs.splice(i, 1);
    t.tabEl.remove(); t.view.remove();
    if (!tabs.length) { createTab(); return; }
    if (activeId === id) activate(tabs[Math.min(i, tabs.length - 1)].id);
  }

  const current = () => tabs.find(t => t.id === activeId);

  // ======================================================================
  // Navigation
  // ======================================================================
  function navigate(tab, url, { push = true } = {}) {
    if (push) {
      tab.history = tab.history.slice(0, tab.index + 1);
      tab.history.push(url);
      tab.index = tab.history.length - 1;
    }
    tab.title = "";
    render(tab, url);
    if (tab.id === activeId) updateChrome(tab);
  }

  function makeFrame() {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("allow", "autoplay; fullscreen; encrypted-media; picture-in-picture; clipboard-write; geolocation; microphone; camera");
    iframe.setAttribute("allowfullscreen", "");
    return iframe;
  }

  function render(tab, url) {
    tab.view.innerHTML = "";
    if (!proxy.on) tab.frame = null;
    if (url === "about:home") return renderHome(tab);
    if (url.startsWith(SEARCH)) {
      const q = decodeURIComponent(url.slice(SEARCH.length));
      if (proxy.on) return renderProxySearch(tab, q);
      return renderSearch(tab, q);
    }
    if (isBlocked(url)) return renderBlocked(tab, url);

    const bar = document.createElement("div");
    bar.className = "loading-bar";
    if (proxy.on) {
      tab.pending = true; // la première adresse chargée remplace l'entrée (redirections)
      proxyGo(tab, url);
      const iframe = tab.frame;
      tab.view.append(bar, iframe);
      requestAnimationFrame(() => bar.style.width = "70%");
      if (!iframe.__navLoad) {
        iframe.__navLoad = true;
        iframe.addEventListener("load", () => {
          const b = tab.view.querySelector(".loading-bar");
          if (b) { b.style.width = "100%"; setTimeout(() => b.style.opacity = 0, 300); }
          hookFrame(tab, iframe);
        });
      }
      return;
    }
    const iframe = makeFrame();
    tab.view.append(bar, iframe);
    requestAnimationFrame(() => bar.style.width = "70%");
    iframe.addEventListener("load", () => {
      bar.style.width = "100%";
      setTimeout(() => bar.style.opacity = 0, 300);
    });
    {
      iframe.setAttribute("referrerpolicy", "no-referrer-when-downgrade");
      iframe.src = url;
    }
  }

  // Garde la page dans le navigateur : liens « nouvel onglet », window.open, liens qui veulent sortir
  function hookFrame(tab, iframe) {
    let w, doc;
    try { w = iframe.contentWindow; doc = w.document; void w.location.href; } catch { return; }
    syncFrame(tab);
    if (w.__navHooked) return;
    w.__navHooked = true;
    const pageUrl = () => realUrl(w.location.href);

    try {
      w.open = function (u) {
        const real = realUrl(u || "about:blank", pageUrl());
        if (real && /^https?:/.test(real)) createTab(real);
        return null;
      };
    } catch {}

    doc.addEventListener("click", e => {
      const a = e.target.closest && e.target.closest("a[href]");
      if (!a || e.defaultPrevented) return;
      const target = (a.getAttribute("target") || "").toLowerCase();
      const raw = a.getAttribute("href") || "";
      if (/^(javascript:|#)/i.test(raw)) return;
      const real = realUrl(a.href, pageUrl());
      if (!real || !/^https?:/.test(real)) return;
      const newTab = target === "_blank" || target === "_new" || e.ctrlKey || e.metaKey || e.button === 1;
      if (newTab) {
        e.preventDefault(); e.stopImmediatePropagation();
        createTab(real, { background: e.ctrlKey || e.metaKey });
      } else if (target === "_top" || target === "_parent") {
        e.preventDefault(); e.stopImmediatePropagation();
        proxyGo(tab, real);
      }
    }, true);
    doc.addEventListener("auxclick", e => {
      const a = e.button === 1 && e.target.closest && e.target.closest("a[href]");
      if (!a) return;
      const real = realUrl(a.href, pageUrl());
      if (real && /^https?:/.test(real)) { e.preventDefault(); createTab(real, { background: true }); }
    }, true);
    doc.addEventListener("submit", e => {
      const f = e.target;
      const t = (f.getAttribute("target") || "").toLowerCase();
      if (t === "_blank" || t === "_top" || t === "_parent") f.setAttribute("target", "_self");
    }, true);
  }

  // Met à jour l'adresse, le titre et l'historique quand on navigue à l'intérieur d'une page
  function syncFrame(tab) {
    if (!tab.frame || !tab.frame.isConnected) return;
    let href, title;
    try { href = tab.frame.contentWindow.location.href; title = tab.frame.contentDocument.title; } catch { return; }
    const real = realUrl(href);
    if (!real || !/^https?:/.test(real)) return;
    let changed = false, urlChanged = false;
    if (tab.pending) {
      tab.pending = false;
      if (real !== tab.history[tab.index]) { tab.history[tab.index] = real; urlChanged = true; }
    } else if (real !== tab.history[tab.index]) {
      tab.history = tab.history.slice(0, tab.index + 1);
      tab.history.push(real);
      tab.index = tab.history.length - 1;
      urlChanged = true;
    }
    if (urlChanged) { tab.title = title || ""; changed = true; }
    else if (title && title !== tab.title) { tab.title = title; changed = true; }
    if (changed) updateChrome(tab);
  }
  setInterval(() => tabs.forEach(t => { if (t.frame && t.frame.isConnected) { syncFrame(t); hookFrame(t, t.frame); } }), 800);

  function renderHome(tab) {
    const el = document.createElement("div");
    el.className = "home";
    el.innerHTML = `
      <h1>Navi<span>gateur</span></h1>
      <p class="sub">Surfe sur le web sans quitter cette page</p>
      <form class="search"><input placeholder="Rechercher ou saisir une adresse" spellcheck="false"><button>Go</button></form>
      <div class="shortcuts"></div>
      <p class="tip"></p>`;
    el.querySelector(".tip").textContent = proxy.on
      ? `Mode proxy actif : tous les sites restent dans le navigateur. Recherche avec ${ENGINES[engine].name} (modifiable avec ⚙). Utilise ★ pour ajouter un site à tes raccourcis.`
      : "Mode simple : certains sites (Google, YouTube, Instagram…) refusent de s'afficher ici et s'ouvriront dans un vrai onglet. Branche un serveur proxy avec ⚙ pour que tout reste dans le navigateur.";
    const form = el.querySelector("form"), input = el.querySelector("input");
    form.addEventListener("submit", e => {
      e.preventDefault();
      const u = normalize(input.value);
      if (u) navigate(tab, u);
    });
    const grid = el.querySelector(".shortcuts");
    shortcuts.forEach((s, i) => {
      const b = document.createElement("button");
      b.className = "shortcut";
      b.innerHTML = `<span class="ic"><img alt=""></span><span></span><span class="rm" title="Retirer">✕</span>`;
      b.querySelector("img").src = favicon(s.url);
      b.children[1].textContent = s.name;
      b.addEventListener("click", e => {
        if (e.target.closest(".rm")) {
          shortcuts.splice(i, 1); store.set("nav.shortcuts", shortcuts); renderHome(tab); return;
        }
        navigate(tab, fixUrl(s.url));
      });
      grid.appendChild(b);
    });
    tab.view.innerHTML = "";
    tab.view.appendChild(el);
    if (tab.id === activeId) setTimeout(() => input.focus(), 0);
  }

  // Résultats de recherche en mode proxy : on récupère les résultats Bing (format RSS) via le serveur
  // et on les affiche nous-mêmes. Chaque résultat s'ouvre dans le navigateur.
  async function fetchResults(q, first) {
    // Attention : les paramètres cc= et mkt= font renvoyer des résultats sans rapport par Bing
    const url = "https://www.bing.com/search?format=rss&setlang=fr&count=15&q=" + encodeURIComponent(q) + (first > 1 ? "&first=" + first : "");
    const r = await proxy.transport.request(new URL(url), "GET", null,
      [["Accept-Language", "fr-FR,fr;q=0.9"], ["Accept", "application/rss+xml,text/xml;q=0.9,*/*;q=0.8"]], undefined);
    const text = await new Response(r.body).text();
    const xml = new DOMParser().parseFromString(text, "text/xml");
    return [...xml.querySelectorAll("item")].map(it => ({
      title: it.querySelector("title")?.textContent || "",
      link: it.querySelector("link")?.textContent || "",
      desc: it.querySelector("description")?.textContent || "",
    })).filter(x => /^https?:/.test(x.link));
  }

  function renderProxySearch(tab, q) {
    const el = document.createElement("div");
    el.className = "results";
    el.innerHTML = `
      <form class="serp-bar"><input spellcheck="false"><button>Rechercher</button></form>
      <div class="res-links"></div>
      <div class="res-list"></div>
      <div class="res-more"></div>`;
    const input = el.querySelector("input");
    input.value = q;
    el.querySelector("form").addEventListener("submit", e => {
      e.preventDefault();
      const u = normalize(input.value);
      if (u) navigate(tab, u);
    });
    const links = el.querySelector(".res-links");
    [["Images", ENGINES.images.url(q)], ["Wikipédia", ENGINES.wiki.url(q)], ["Page Bing", ENGINES.bing.url(q)],
     ["Google", ENGINES.google.url(q)], ["DuckDuckGo", ENGINES.duckduckgo.url(q)]].forEach(([name, u]) => {
      const b = document.createElement("button");
      b.className = "chip"; b.textContent = name;
      b.addEventListener("click", () => navigate(tab, u));
      links.appendChild(b);
    });
    const list = el.querySelector(".res-list"), more = el.querySelector(".res-more");
    const seen = new Set();
    let first = 1, tries = 0;

    const load = async () => {
      more.innerHTML = `<p class="res-msg">Recherche en cours…${tries ? " (le serveur se réveille, ça peut prendre jusqu'à une minute)" : ""}</p>`;
      let items;
      try { items = await fetchResults(q, first); }
      catch (e) {
        console.error(e);
        if (tries++ < 3) { setTimeout(load, 4000); return; }
        more.innerHTML = `<p class="res-msg">Impossible d'obtenir les résultats. Le serveur est peut-être en veille : réessaie dans un instant.</p>`;
        const retry = document.createElement("button"); retry.className = "btn"; retry.textContent = "Réessayer";
        retry.addEventListener("click", () => { tries = 0; load(); });
        more.appendChild(retry);
        return;
      }
      items = items.filter(it => !seen.has(it.link));
      items.forEach(it => {
        seen.add(it.link);
        const r = document.createElement("div");
        r.className = "res";
        r.innerHTML = `<div class="res-site"><img alt=""><span></span></div><a class="res-title"></a><p></p>`;
        r.querySelector("img").src = favicon(it.link);
        r.querySelector(".res-site span").textContent = it.link.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
        const a = r.querySelector("a");
        a.textContent = it.title || it.link; a.href = it.link;
        a.addEventListener("click", e => {
          e.preventDefault();
          if (e.ctrlKey || e.metaKey) createTab(it.link, { background: true });
          else navigate(tab, it.link);
        });
        a.addEventListener("auxclick", e => { if (e.button === 1) { e.preventDefault(); createTab(it.link, { background: true }); } });
        r.querySelector("p").textContent = it.desc;
        list.appendChild(r);
      });
      more.innerHTML = "";
      if (!list.children.length) {
        more.innerHTML = `<p class="res-msg">Aucun résultat. Essaie les boutons au-dessus (Page Bing, Google…).</p>`;
      } else if (items.length) {
        const b = document.createElement("button"); b.className = "btn"; b.textContent = "Plus de résultats";
        b.addEventListener("click", () => { first += 15; tries = 0; load(); });
        more.appendChild(b);
      }
    };
    tab.view.appendChild(el);
    load();
  }

  // Page de recherche du mode simple (moteurs qui acceptent l'affichage intégré)
  function renderSearch(tab, q) {
    const el = document.createElement("div");
    el.className = "serp";
    const bar = document.createElement("div");
    bar.className = "engines";
    bar.innerHTML = "<span>Chercher avec :</span>";
    const iframe = makeFrame();
    const frameEngine = ENGINES[engine].frame ? engine : "bing";
    const show = key => {
      iframe.src = ENGINES[key].url(q);
      bar.querySelectorAll(".chip[data-e]").forEach(c => c.classList.toggle("on", c.dataset.e === key));
    };
    Object.entries(ENGINES).filter(([, e]) => e.frame).forEach(([key, e]) => {
      const c = document.createElement("button");
      c.className = "chip"; c.dataset.e = key; c.textContent = e.name;
      c.addEventListener("click", () => {
        if (key !== "images") { engine = key; store.set("nav.engine", key); }
        show(key);
      });
      bar.appendChild(c);
    });
    const g = document.createElement("button");
    g.className = "chip"; g.textContent = "Google ↗"; g.title = "Ouvre Google dans un vrai onglet";
    g.addEventListener("click", () => window.open("https://www.google.com/search?q=" + encodeURIComponent(q), "_blank", "noopener"));
    bar.appendChild(g);
    el.append(bar, iframe);
    tab.view.appendChild(el);
    show(frameEngine);
  }

  function renderBlocked(tab, url) {
    const el = document.createElement("div");
    el.className = "blocked";
    el.innerHTML = `
      <div class="big">🔒</div>
      <h2></h2>
      <p>Ce site interdit d'être affiché à l'intérieur d'une autre page.
      Branche un serveur proxy avec ⚙ pour qu'il s'ouvre ici, ou ouvre-le dans un vrai onglet.</p>
      <div class="actions">
        <button class="btn primary" data-a="open">Ouvrir dans un nouvel onglet</button>
        <button class="btn" data-a="settings">Brancher un serveur proxy</button>
        <button class="btn" data-a="home">Retour à l'accueil</button>
      </div>`;
    el.querySelector("h2").textContent = host(url) + " ne peut pas s'afficher ici";
    el.addEventListener("click", e => {
      const a = e.target.closest("[data-a]")?.dataset.a;
      if (a === "open") window.open(url, "_blank", "noopener");
      if (a === "home") navigate(tab, "about:home");
      if (a === "settings") openSettings();
    });
    tab.view.appendChild(el);
  }

  function updateChrome(tab) {
    const url = tab.history[tab.index];
    if (url === undefined) return;
    const home = url === "about:home";
    if (tab.id === activeId && document.activeElement !== urlInput) urlInput.value = home ? "" : displayUrl(url);
    const title = home ? "Nouvel onglet" : (tab.title || siteName(url));
    tab.tabEl.querySelector(".title").textContent = title;
    tab.tabEl.title = home ? "Nouvel onglet" : title + "\n" + url;
    const fav = tab.tabEl.querySelector(".fav");
    const favSrc = home ? document.querySelector("link[rel=icon]").href
      : favicon(url.startsWith(SEARCH) ? "https://www.bing.com" : url);
    if (fav.getAttribute("src") !== favSrc) fav.src = favSrc;
    if (tab.id !== activeId) return;
    $("#btn-back").disabled = tab.index <= 0;
    $("#btn-fwd").disabled = tab.index >= tab.history.length - 1;
    $("#btn-ext").disabled = home;
    $("#btn-star").disabled = home;
    document.title = title + " – Navigateur";
  }

  function siteName(u) {
    if (u.startsWith(SEARCH)) return decodeURIComponent(u.slice(SEARCH.length)) + " – Recherche";
    try {
      const url = new URL(u);
      if (url.pathname.startsWith("/embed/") && url.hostname.includes("youtube")) return "YouTube";
      return host(u);
    } catch { return u; }
  }

  function displayUrl(u) {
    if (u.startsWith(SEARCH)) return decodeURIComponent(u.slice(SEARCH.length));
    return u;
  }

  // ======================================================================
  // Réglages (⚙)
  // ======================================================================
  function openSettings() {
    const m = $("#settings");
    m.querySelector("#srv").value = serverUrl ? toHttp(toWss(serverUrl)).replace(/\/$/, "") : "";
    const sel = m.querySelector("#eng");
    sel.innerHTML = "";
    Object.entries(ENGINES).filter(([k]) => k !== "images").forEach(([k, e]) => {
      const o = document.createElement("option"); o.value = k;
      o.textContent = e.name + (k === "bing" ? " (recommandé)" : e.frame ? "" : " (mode proxy uniquement)");
      if (k === engine) o.selected = true;
      sel.appendChild(o);
    });
    m.querySelector("#srv-state").textContent = proxy.on ? "✅ Connecté : tout reste dans le navigateur."
      : serverUrl ? "⚠️ Serveur enregistré mais le mode proxy n'a pas démarré." + (proxy.error ? "\nDétail : " + proxy.error : "")
      : "Aucun serveur : mode simple.";
    $("#srv-restart").hidden = proxy.on || !serverUrl;
    $("#srv-on").hidden = !!serverUrl;   // mode simple : bouton pour remettre le serveur Render
    $("#srv-off").hidden = !serverUrl;
    m.hidden = false;
  }

  async function testServer(u) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 60000);
    try {
      const r = await fetch(toHttp(toWss(u)), { signal: ctl.signal, cache: "no-store" });
      return r.ok;
    } catch { return false; } finally { clearTimeout(t); }
  }

  $("#settings").addEventListener("click", e => { if (e.target.id === "settings" || e.target.dataset.close !== undefined) $("#settings").hidden = true; });
  $("#eng").addEventListener("change", e => { engine = e.target.value; store.set("nav.engine", engine); });
  $("#srv-save").addEventListener("click", async () => {
    const v = $("#srv").value.trim();
    const state = $("#srv-state");
    if (!v) { store.del("nav.server"); location.reload(); return; }
    let wss;
    try { wss = toWss(v); } catch { state.textContent = "❌ Adresse invalide."; return; }
    state.textContent = "⏳ Connexion au serveur… (jusqu'à 1 minute s'il était en veille)";
    const ok = await testServer(wss);
    if (!ok) { state.textContent = "❌ Le serveur ne répond pas. Vérifie l'adresse et qu'il est bien « Live » sur Render."; return; }
    store.set("nav.server", wss);
    state.textContent = "✅ Serveur trouvé ! Redémarrage…";
    setTimeout(() => location.reload(), 600);
  });
  $("#srv-restart").addEventListener("click", async () => {
    const state = $("#srv-state");
    state.textContent = "⏳ Redémarrage du mode proxy…";
    try {
      for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    } catch {}
    location.reload();
  });
  $("#srv-off").addEventListener("click", () => {
    if (!confirm("Désactiver le mode proxy ? Les sites qui refusent l'affichage intégré s'ouvriront dans un vrai onglet.\n(Tu pourras le réactiver ici à tout moment.)")) return;
    store.set("nav.server", ""); location.reload();
  });
  $("#srv-on").addEventListener("click", () => { store.set("nav.server", DEFAULT_SERVER); location.reload(); });

  // ======================================================================
  // Contrôles
  // ======================================================================
  $("#urlform").addEventListener("submit", e => {
    e.preventDefault();
    const u = normalize(urlInput.value);
    if (u) { navigate(current(), u); urlInput.blur(); }
  });
  urlInput.addEventListener("focus", () => urlInput.select());

  $("#btn-back").addEventListener("click", () => {
    const t = current(); if (t.index > 0) { t.index--; navigate(t, t.history[t.index], { push: false }); }
  });
  $("#btn-fwd").addEventListener("click", () => {
    const t = current(); if (t.index < t.history.length - 1) { t.index++; navigate(t, t.history[t.index], { push: false }); }
  });
  $("#btn-reload").addEventListener("click", () => {
    const t = current();
    if (t.frame && t.frame.isConnected) { try { t.frame.contentWindow.location.reload(); return; } catch {} }
    render(t, t.history[t.index]);
  });
  $("#btn-home").addEventListener("click", () => navigate(current(), "about:home"));
  $("#btn-ext").addEventListener("click", () => {
    const t = current(); const u = t.history[t.index];
    if (u === "about:home") return;
    const real = u.startsWith(SEARCH) ? ENGINES[engine].url(decodeURIComponent(u.slice(SEARCH.length))) : u;
    window.open(real, "_blank", "noopener");
  });
  $("#btn-star").addEventListener("click", () => {
    const t = current(); const u = t.history[t.index];
    if (u === "about:home") return;
    if (shortcuts.some(s => s.url === u)) return toast("Déjà dans tes raccourcis");
    shortcuts.push({ name: (t.title || siteName(u)).replace(/ – (Google|Recherche)$/, "").slice(0, 40), url: u });
    store.set("nav.shortcuts", shortcuts);
    toast("Ajouté aux raccourcis ★");
    tabs.forEach(tb => { if (tb.history[tb.index] === "about:home") renderHome(tb); });
  });
  $("#btn-settings").addEventListener("click", openSettings);
  $("#newtab").addEventListener("click", () => createTab());

  document.addEventListener("keydown", e => {
    if (e.altKey && e.key.toLowerCase() === "t") { e.preventDefault(); createTab(); }
    if (e.altKey && e.key.toLowerCase() === "w") { e.preventDefault(); closeTab(activeId); }
    if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); $("#btn-back").click(); }
    if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); $("#btn-fwd").click(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "l") { e.preventDefault(); urlInput.focus(); }
    if (e.key === "Escape") $("#settings").hidden = true;
  });

  // ======================================================================
  // Démarrage
  // ======================================================================
  (async () => {
    // ?server=xxx.onrender.com permet de brancher le serveur en un clic
    const params = new URLSearchParams(location.search);
    if (params.get("server")) {
      try { serverUrl = toWss(params.get("server")); store.set("nav.server", serverUrl); } catch {}
    }
    await initProxy();
    updateStatus();
    const start = params.get("url") || params.get("q");
    createTab(start ? normalize(start) : undefined);
  })();
})();
