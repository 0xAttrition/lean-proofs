// Public token metadata. The token mint, name, supply, cap and all signing facts always
// come from the on-chain reader. Off-chain content is limited to artwork, prose and links.
const VOLUME = "https://lean-amm-api-production.up.railway.app";
const GATEWAYS = ["https://gateway.pinata.cloud/ipfs/", "https://ipfs.io/ipfs/", "https://dweb.link/ipfs/"];
const CID = /^(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58})$/;
const invalid = /[\s\\<>"\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const https = (s) => {
  if (typeof s !== "string" || s.length > 2048 || !/^https:\/\//i.test(s) || invalid.test(s)) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || u.username || u.password || u.port ||
        !/^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z][a-z\d-]*$/i.test(u.hostname) ||
        /\.(?:test|internal|local|localhost|lan|home|arpa|onion|invalid)$/i.test(u.hostname) ||
        u.hostname === "localhost" || /(?:^|\.)helius(?:-rpc)?\./i.test(u.hostname) ||
        /(?:[?&])(?:api[-_]?key|access[-_]?token|secret)=/i.test(u.href)) return null;
    return u;
  } catch { return null; }
};
export function publicLink(s, field = "website") {
  const value = typeof s === "string" ? s.trim() : "";
  const u = value.length <= 200 ? https(value) : null;
  if (!u) return "";
  const h = u.hostname.replace(/^www\./, "");
  if (field === "twitter" && !["x.com", "twitter.com"].includes(h)) return "";
  if (field === "telegram" && h !== "t.me") return "";
  if (field === "discord" && !["discord.gg", "discord.com"].includes(h)) return "";
  return value;
}

function ipfsPath(s) {
  const slash = s.indexOf("/"), id = slash < 0 ? s : s.slice(0, slash);
  if (!CID.test(id)) return "";
  const tail = slash < 0 ? "" : s.slice(slash);
  if (/(?:^|\/)\.{1,2}(?:\/|$)|%2e|%2f|%5c/i.test(tail)) return "";
  return id + tail;
}

/** Expand storage URIs and known public gateways. Never route a generic URL to a server-side fetch. */
export function assetUrls(raw, base) {
  if (typeof raw !== "string" || !raw.trim()) return [];
  let s = raw.trim().replace(/\0+$/, "");
  if (s.length > 2048 || invalid.test(s)) return [];
  if (s.startsWith("ar://")) {
    if (!/^ar:\/\/[a-zA-Z0-9_-]{43}(?:\/[^?#]*)?$/.test(s)) return [];
    s = "https://arweave.net/" + s.slice(5);
  }
  if (/^ipfs:\/\//i.test(s)) {
    const p = ipfsPath(s.replace(/^ipfs:\/\/(?:ipfs\/)?/i, ""));
    return p ? GATEWAYS.map(g => g + p) : [];
  }
  if (base && !/^[a-z][a-z+\-.]*:|^\/\//i.test(s)) {
    try { s = new URL(s, base).href; } catch { return []; }
  }
  const u = https(s);
  if (!u) return [];
  if (/^(?:gateway\.pinata\.cloud|ipfs\.io|dweb\.link|cloudflare-ipfs\.com)$/.test(u.hostname) && u.pathname.startsWith("/ipfs/")) {
    const p = ipfsPath(u.pathname.slice(6));
    if (p) return [...new Set([u.href, ...GATEWAYS.map(g => g + p)])];
  }
  return [u.href];
}

export function projectRef(uri, hasImage) {
  const u = https(uri), tag = hasImage ? "LLP1:" : "LLD1:";
  if (u && !u.search && !u.hash) {
    const id = u.pathname.slice(6);
    if (u.hostname === "gateway.pinata.cloud" && u.pathname.startsWith("/ipfs/") && CID.test(id)) return tag + id;
    if (u.origin === VOLUME && /^\/m\/[0-9a-f]{16}\.json$/.test(u.pathname)) return tag + u.pathname.slice(1, -5);
  }
  throw Error("The project file has no supported permanent reference.");
}
export function projectUri(ref) {
  if (typeof ref !== "string" || !/^LL[PD]1:/.test(ref)) return "";
  const p = ref.slice(5);
  return CID.test(p) ? "ipfs://" + p : /^m\/[0-9a-f]{16}$/.test(p) ? VOLUME + "/" + p + ".json" : "";
}

const clean = s => typeof s === "string" ? s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, 500) : "";
export function displayFields(j, uri) {
  if (!j || typeof j !== "object" || Array.isArray(j)) throw Error("The metadata file must contain a JSON object.");
  const file = Array.isArray(j.properties?.files) && j.properties.files.find(f => typeof f?.uri === "string" && /^image\//.test(f.type));
  const art = j.image || j.image_uri || file?.uri;
  const urls = assetUrls(art, uri);
  const out = { urls, name: j.name, symbol: j.symbol, description: clean(j.description), imageProvided: Boolean(art) };
  for (const kind of ["website", "twitter", "telegram", "discord"]) {
    const value = j[kind] || j.extensions?.[kind] || j.links?.[kind] ||
      (kind === "website" ? j.external_url : kind === "twitter" ? j.x : "");
    out[kind] = publicLink(value, kind);
  }
  return out;
}

async function jsonBody(response) {
  const limit = 256 * 1024;
  if (!response.ok || +response.headers.get("content-length") > limit || !response.body) throw Error();
  const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal:true });
  let len = 0, data = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if ((len += value.byteLength) > limit) throw Error();
      data += decoder.decode(value, { stream: true });
    }
    return JSON.parse(data + decoder.decode());
  } finally { await reader.cancel().catch(() => {}); }
}
const cache = new Map();
async function resolve(uri, request) {
  const list = assetUrls(uri);
  if (!list.length) throw Error("Use a public HTTPS, IPFS or Arweave metadata file.");
  if (/\.(?:png|jpe?g|webp|gif)(?:[?#]|$)/i.test(list[0])) return { urls: list, direct: true };
  for (const url of list) {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 4800);
    try {
      // Public gateways commonly redirect a CID to a per-file subdomain.
      const gateway = GATEWAYS.some(g => url.startsWith(g)) || url.startsWith("https://arweave.net/");
      const res = await request(url, { credentials: "omit", referrerPolicy: "no-referrer",
        redirect: gateway ? "follow" : "error", signal: stop.signal, headers: { Accept: "application/json, */*;q=0.5" } });
      if (res.redirected && (!gateway || !https(res.url))) {
        await res.body?.cancel().catch(() => {});
        continue;
      }
      if (res.ok && /^image\/(?:png|jpeg|gif|webp)(?:;|$)/i.test(res.headers.get("content-type") || "")) {
        await res.body?.cancel().catch(() => {});
        return { urls: list, direct: true };
      }
      const fields = displayFields(await jsonBody(res), res.redirected ? res.url : url);
      if (fields.description || fields.urls.length || fields.website || fields.twitter || fields.telegram || fields.discord || list.length === 1) return fields;
    } catch { /* Try another gateway without propagating untrusted response text. */ }
    finally { clearTimeout(timer); }
  }
  throw Error("The project JSON could not be read. Check public access and browser permissions, then retry.");
}
export function readProject(uri, { fresh = false, request = fetch } = {}) {
  const saved = cache.get(uri);
  if (!fresh && saved && saved.until > Date.now()) return saved.promise;
  const promise = resolve(uri, request);
  if (cache.size >= 160) cache.delete(cache.keys().next().value);
  cache.set(uri, { promise, until: Date.now() + 180000 });
  promise.catch(() => { if (cache.get(uri)?.promise === promise) cache.delete(uri); });
  return promise;
}

// Loading the actual image is a separate check. A reachable metadata file with a broken
// image must never be presented to the creator as a verified preview.
export async function loadArt(urls) {
  for (const url of urls) {
    const image = new Image();
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.alt = "";
    const valid = await new Promise(resolve => {
      const finish = ok => {
        clearTimeout(timer); image.onload = image.onerror = null;
        if (!ok) image.removeAttribute("src");
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), 6500);
      image.onload = () => finish(image.naturalWidth > 0 && image.naturalHeight > 0 &&
        image.naturalWidth * image.naturalHeight <= 25_000_000);
      image.onerror = () => finish(false);
      image.src = url;
    });
    if (valid) return image;
  }
  return null;
}
export async function verifyMetadata(uri, options = {}) {
  const info = await readProject(uri, { fresh: true, ...options });
  if (info.direct) throw Error("This is an image link. Upload the image or paste a metadata JSON link.");
  if ((info.imageProvided || options.requireImage) && (!info.urls.length || !await loadArt(info.urls))) {
    throw Error("The metadata image could not be opened. Check the image link and retry.");
  }
  return info;
}

// Link text is fixed. No fields supplied by a token or a creator become markup.
export function drawProject(el, info, label = "From the project") {
  el.replaceChildren();
  const title = document.createElement("span");
  title.className = "pr-byline"; title.textContent = label;
  const text = document.createElement("p"); text.textContent = info.description || "";
  const links = document.createElement("div"); links.className = "pr-links";
  for (const [field, name] of [["website","Website"],["twitter","X"],["telegram","Telegram"],["discord","Discord"]]) {
    const href = publicLink(info[field], field);
    if (!href) continue;
    const a = document.createElement("a");
    a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer nofollow ugc"; a.referrerPolicy = "no-referrer";
    a.textContent = (field === "website" ? new URL(href).hostname.replace(/^www\./, "") : name) + " ↗";
    a.title = href; a.setAttribute("aria-label", name + " · " + new URL(href).hostname + " (opens in new tab)");
    links.append(a);
  }
  el.hidden = !text.textContent && !links.childElementCount;
  if (!el.hidden) el.append(title, ...(text.textContent ? [text] : []), ...(links.childElementCount ? [links] : []));
}

async function fillBadge(el) {
  if (!el.isConnected) return;
  const { tokenUri, project, localArt } = el.dataset;
  const detail = el.classList.contains("big") ? document.getElementById("projectDetails") : null;
  const ref = projectUri(project);
  const override = ref ? await readProject(ref).catch(() => null) : null;
  if (!el.isConnected) return;
  const standard = tokenUri && !localArt && (!override || project.startsWith("LLD1:"))
    ? await readProject(tokenUri).catch(() => null) : null;
  if (!el.isConnected) return;
  const info = override || standard;
  if (info && detail?.isConnected) drawProject(detail, info, override ? "From the Fair Launch creator" : "From the token metadata");
  const overrideImage = override && project.startsWith("LLP1:");
  const urls = localArt ? [localArt] : overrideImage ? override.urls : standard?.urls;
  let image = urls?.length ? await loadArt(urls) : null;
  // A broken presale image should not hide a working token image.
  if (!image && el.isConnected && overrideImage && tokenUri && !localArt) {
    const backup = await readProject(tokenUri).catch(() => null);
    if (backup?.urls?.length && el.isConnected) image = await loadArt(backup.urls);
  }
  if (image && el.isConnected) el.replaceChildren(image);
}

const queue = [];
let active = 0;
function drain() {
  while (active < 5 && queue.length) {
    const el = queue.shift();
    if (!el.isConnected) continue;
    active++;
    fillBadge(el).catch(() => {}).finally(() => { active--; drain(); });
  }
}
const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
  for (const entry of entries) if (entry.isIntersecting) {
    observer.unobserve(entry.target); queue.push(entry.target);
  }
  drain();
}, { rootMargin: "280px" }) : null;
const observed = new Set();
export function hydrateBadges(root) {
  for (const el of observed) if (!el.isConnected) { observer?.unobserve(el); observed.delete(el); }
  for (const el of root.querySelectorAll("[data-token-uri],[data-project],[data-local-art]")) {
    if (observed.has(el)) continue;
    observed.add(el);
    if (observer && !el.classList.contains("big")) observer.observe(el);
    else queue.unshift(el);
  }
  drain();
}
