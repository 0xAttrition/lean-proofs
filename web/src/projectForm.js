import { uploadProject } from "./projectUpload.js";
import { publicLink, assetUrls, projectRef, verifyMetadata, drawProject } from "./project.js";

export const emptyProject = () => ({
  image: "", description: "", website: "", twitter: "", telegram: "",
  socialOpen: false, error: "", busy: false, checked: null, saved: null
});
export const hasProject = p => Boolean(p && [p.image, p.description, p.website, p.twitter, p.telegram].some(x => x?.trim()));
function normalized(raw, kind) {
  const value = raw.trim();
  if (kind === "twitter" && /^@?[a-z0-9_]{1,15}$/i.test(value)) return "https://x.com/" + value.replace(/^@/, "");
  if (kind === "telegram" && /^@?[a-z0-9_]{3,32}$/i.test(value)) return "https://t.me/" + value.replace(/^@/, "");
  if (!value || /^[a-z][a-z0-9+.-]*:/i.test(value)) return value;
  return "https://" + value;
}
export const fields = p => ({
  image: p.image, description: p.description.trim(),
  ...Object.fromEntries(["website","twitter","telegram"].map(k => [k, normalized(p[k], k)]))
});
function fileError(msg) { return new Error(msg); }
export function projectProblem(p, uri = "") {
  if (p.busy) return "Wait for the artwork to finish loading.";
  if (p.error) return p.error;
  if (uri && hasProject(p)) return "Choose a hosted metadata file or fill in your project details here. Clear one to continue.";
  if (uri && !assetUrls(uri).length) return "Use a public HTTPS, IPFS or Arweave metadata address.";
  if (p.description.length > 500 || /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(p.description)) return "Use plain text and up to 500 characters.";
  const out = fields(p);
  for (const [key, word] of [["website", "a public HTTPS website"], ["twitter", "an X handle or x.com link"], ["telegram", "a Telegram handle or t.me link"]]) {
    if (out[key] && !publicLink(out[key], key)) return "Enter " + word + " without credentials, up to 200 characters.";
  }
  return "";
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(fileError("We couldn't read this file. Choose another image."));
    reader.readAsDataURL(file);
  });
}
const canvas = () => Object.assign(document.createElement("canvas"), {width: 512, height: 512});
function initials(symbol) {
  const c = canvas(), ctx = c.getContext("2d");
  ctx.fillStyle = "#253e46"; ctx.fillRect(0, 0, 512, 512);
  ctx.fillStyle = "#f1fbd5"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = "bold 192px sans-serif";
  const letters = Array.from(symbol.replace(/[^\p{L}\p{N}]/gu, "")).slice(0,2).join("").toUpperCase();
  ctx.fillText(letters || "•", 256, 265, 450);
  return c.toDataURL("image/png");
}

export async function prepareArt(file) {
  if (!file?.size || file.size > 10_000_000 || !["image/png","image/jpeg","image/webp","image/gif"].includes(file.type))
    throw fileError("Choose a PNG, JPEG, WebP or GIF up to 10 MB.");
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    if (!width || !height || width * height > 32_000_000) throw Error();
    if (file.type === "image/gif") {
      if (file.size > 1_000_000 || width > 4096 || height > 4096) throw fileError("Choose a GIF under 1 MB and up to 4096 pixels wide and tall.");
      return await readFile(file);
    }
    // Strip private EXIF, preserve proportions and keep the whole logo visible.
    const c = canvas(), ctx = c.getContext("2d");
    const factor = Math.min(512 / width, 512 / height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, (512-width*factor)/2, (512-height*factor)/2, width*factor, height*factor);
    const png = c.toDataURL("image/png");
    if (png.startsWith("data:image/png;") && png.length < 1_310_000) return png;
    const webp = c.toDataURL("image/webp", 0.94);
    if (webp.startsWith("data:image/webp;") && webp.length < 1_310_000) return webp;
    throw Error();
  } catch (e) {
    if (e?.message?.startsWith("Choose a GIF")) throw e;
    throw fileError("We couldn't open this image. Try a smaller PNG or JPEG.");
  } finally { bitmap?.close(); }
}

export function projectEditor(p, esc, existing = false, uri = "") {
  const inp = (k, title, hint) => `<div class="field"><label for="pr_${k}">${title}</label>
    <input id="pr_${k}" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="200"
      value="${esc(p[k])}" placeholder="${hint}"></div>`;
  const warning = projectProblem(p, uri);
  return `<section class="pr-editor" aria-label="Project details">
    <div class="pr-section"><h3>Project details</h3><small>Optional</small></div>
    ${existing ? '<p class="hint">These details appear on this Fair Launch only. Your original token metadata stays unchanged.</p>' : ""}
    <div class="pr-drop" id="prDrop">
      <span class="pr-thumb">${p.image ? `<img src="${p.image}" alt="Selected project image">` :
        '<svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="9" r="2"/><path d="M4 18l5-5 4 4 4-5 4 5"/></svg>'}</span>
      <div><input class="sr" type="file" id="prFile" accept="image/png,image/jpeg,image/webp,image/gif" tabindex="-1" aria-label="Project image">
        <button id="prChoose" type="button" class="linkbtn">${p.image ? "Change image" : existing ? "Add launch image" : "Upload token image"}</button>
        ${p.image || p.error ? '<button id="prRemove" type="button" class="linkbtn">Remove</button>' : ""}
        <small>Drop a PNG, JPEG or WebP up to 10 MB, or a GIF up to 1 MB.</small>
      </div>
    </div>
    <div class="field"><label for="prDescription">Description <small id="prChars">${p.description.length}/500</small></label>
      <textarea id="prDescription" rows="3" maxlength="500" placeholder="What are you building, and who is it for?">${esc(p.description)}</textarea></div>
    <details class="pr-socials" id="prSocials"${p.socialOpen ? " open" : ""}>
      <summary>Website &amp; socials <span>${[p.website,p.twitter,p.telegram].filter(Boolean).length || "+"}</span></summary>
      ${inp("website","Website","example.com")}
      <div class="frow">${inp("twitter","X","@project")}${inp("telegram","Telegram","t.me/project")}</div>
    </details>
    <p id="prError" role="alert" class="msg bad"${warning ? "" : " hidden"}>${esc(warning)}</p>
    ${hasProject(p) ? `<small class="hint">${!p.image && !existing ? "Your symbol will be used as a monogram. " : ""}Approve a wallet message to publish on IPFS. The files may remain public if you cancel the transaction.</small>` : ""}
    <div id="prPending" class="hint" role="status"></div>
  </section>`;
}

export function bindProject(p, update) {
  const get = id => document.getElementById(id);
  const drop = get("prDrop"), pick = get("prFile");
  if (!drop || !pick) return;
  const current = () => p === update.current();
  const change = async file => {
    if (!file || p.busy || !current()) return;
    p.busy = true; p.error = ""; p.saved = null; update.changed();
    get("prPending").textContent = "Preparing image…";
    try { p.image = await prepareArt(file); }
    catch (e) { p.image = ""; p.error = e.message; }
    finally { p.busy = false; if (current()) update.render(); }
  };
  drop.onclick = e => {
    if (!p.busy && !e.target.closest("#prRemove, #prFile")) pick.click();
  };
  pick.onchange = () => change(pick.files?.[0]);
  if (get("prRemove")) get("prRemove").onclick = () => {
    if (!p.busy) { p.image = ""; p.error = ""; p.saved = null; update.render(); }
  };
  drop.ondragover = e => { e.preventDefault(); drop.classList.add("drag"); };
  drop.ondragleave = () => drop.classList.remove("drag");
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove("drag"); change(e.dataTransfer?.files?.[0]); };
  for (const [id, key] of [["prDescription", "description"], ["pr_website", "website"], ["pr_twitter", "twitter"], ["pr_telegram", "telegram"]]) {
    const field = get(id);
    field.oninput = () => {
      p[key] = field.value; p.saved = null;
      get("prChars").textContent = p.description.length + "/500";
      const error = projectProblem(p, update.uri());
      get("prError").textContent = error; get("prError").hidden = !error;
      update.changed();
    };
  }
  get("prSocials").ontoggle = e => { if (e.currentTarget.isConnected) p.socialOpen = e.currentTarget.open; };
}

export function previewProfile(node, p) {
  if (!node || !hasProject(p)) return;
  drawProject(node, fields(p), "Your project");
}
const keyOf = (p, name, symbol) => JSON.stringify({ ...fields(p), name: name.trim(), symbol: symbol.trim() });
export function published(p, name, symbol) {
  return p?.saved && p.saved.key === keyOf(p, name, symbol) ? p.saved.result : null;
}
export async function publishProject(p, name, symbol, sign, unchanged, request = fetch) {
  const issue = projectProblem(p);
  if (issue) throw Error(issue);
  if (!hasProject(p)) return null;
  const key = keyOf(p, name, symbol), body = JSON.parse(key);
  if (!body.name || !body.symbol || new TextEncoder().encode(body.name).length > 32 ||
      new TextEncoder().encode(body.symbol).length > 10 || /[\s"\\/]/.test(body.symbol)) {
    throw Error("Use a name up to 32 bytes and a symbol up to 10 bytes without spaces or slashes.");
  }
  let result = published(p, name, symbol);
  if (!result) {
    body.image ||= initials(body.symbol);
    const { uri, image } = await uploadProject(body, async (...args) => {
      const headers = await sign(...args);
      if (!unchanged() || key !== keyOf(p, name, symbol)) throw Error("The project changed. Review the updated details.");
      return headers;
    }, request);
    result = { uri, image, ref: projectRef(uri, Boolean(p.image)) };
    if (key !== keyOf(p, name, symbol)) throw Error("The project changed. Review the updated details.");
    p.saved = { key, result };
  }
  const info = await verifyMetadata(result.uri, { requireImage: true, request });
  if (!info.urls.some(u => u === result.image) || ["name","symbol","description","website","telegram","twitter"].some(k => info[k] !== body[k])) {
    throw Error("The published image or project details do not match your preview. Check the details and try again.");
  }
  return result;
}
