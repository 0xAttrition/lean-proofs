// One upload service for the AMM and Launch origins. Never follow user URLs.
import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import { canonical, approval, pinned } from "../src/projectUpload.js";
import { isIP } from "node:net";
import { crc32 } from "node:zlib";

const HOST = "launch.leanclient.app";
const ORIGINS = new Set(["https://" + HOST, "https://amm.leanclient.app", "https://leanclient.app", "https://www.leanclient.app"]);
const UPLOAD = "https://api.pinata.cloud/pinning/pinFileToIPFS";
const IPFS = "https://gateway.pinata.cloud/ipfs/";
const MAX_BODY = 1_500_000, MAX_FILE = 1_000_000, MAX_SIDE = 4096;
const TYPES = { png: "png", jpeg: "jpg", webp: "webp", gif: "gif" };
const FIELDS = new Set(["name", "symbol", "description", "website", "twitter", "telegram", "image"]);
const SOCIAL = { twitter: ["x.com", "twitter.com"], telegram: ["t.me"] };
const JSON_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i;

// Per warm instance. The edge supplies the client address. Group temporary
// IPv6 addresses on the same /64. Never forward client identifiers to Pinata.
const clients = new Map();
const WINDOW = 600_000;
let active = 0;
function client(req) {
  const address = req.headers["x-vercel-forwarded-for"] || req.headers["x-forwarded-for"] || req.socket?.remoteAddress;
  const ip = typeof address === "string" ? address.trim().replace(/^::ffff:/i, "") : "";
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) !== 6 || ip.includes("%")) return "unknown";
  const host = new URL("https://[" + ip + "]/").hostname.slice(1, -1);
  const [front, back = ""] = host.split("::");
  const a = front ? front.split(":") : [], b = back ? back.split(":") : [];
  return [...a, ...Array(8 - a.length - b.length).fill("0"), ...b].slice(0, 4).join(":") + "::/64";
}

function admit(ip, countActive = true) {
  const now = Date.now();
  if (!clients.has(ip) && clients.size >= 4096) {
    for (const [id, state] of clients) {
      if (!state.active && state.times.at(-1) <= now - WINDOW) clients.delete(id);
    }
    if (clients.size >= 4096) return 503;
  }
  const state = clients.get(ip) || { times: [], active: 0 };
  state.times = state.times.filter(t => t > now - WINDOW);
  if (state.times.length >= 10) return 429;
  state.times.push(now);
  clients.set(ip, state);
  if (state.active >= 2) return 429;
  if (countActive && active >= 16) return 503;
  state.active++;
  if (countActive) active++;
  return () => { state.active--; if (countActive) active--; };
}

// Check file framing and dimensions without inflating untrusted pixels.
const fits = (w, h) => w > 0 && h > 0 && w <= MAX_SIDE && h <= MAX_SIDE;
const fitsFrames = (n, w, h) => n > 0 && n <= 256 && n * w * h <= 64_000_000;
const tag = (b, i) => b.toString("latin1", i, i + 4);
function png(b) {
  if (b.length < 57 || b.toString("hex", 0, 8) !== "89504e470d0a1a0a") return false;
  if (tag(b, 12) !== "IHDR" || b.readUInt32BE(8) !== 13 || !fits(b.readUInt32BE(16), b.readUInt32BE(20))) return false;
  const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
  if (!depths[b[25]]?.includes(b[24]) || b[26] || b[27] || b[28] > 1) return false;
  let data = false, frames = 0, animation = 0;
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  for (let i = 8, count = 0; i + 12 <= b.length && count++ < 2048;) {
    const size = b.readUInt32BE(i), end = i + size + 8, type = tag(b, i + 4);
    if (end + 4 > b.length || crc32(b.subarray(i + 4, end)) !== b.readUInt32BE(end)) return false;
    if (!/^[a-zA-Z]{4}$/.test(type) || (i > 8 && type === "IHDR")) return false;
    if (type === "acTL") {
      if (size !== 8 || animation || data) return false;
      animation = b.readUInt32BE(i + 8);
      if (!fitsFrames(animation, w, h)) return false;
    }
    if (type === "fcTL") {
      if (size !== 26 || ++frames > animation) return false;
      const fw = b.readUInt32BE(i + 12), fh = b.readUInt32BE(i + 16);
      if (!fits(fw, fh) || fw + b.readUInt32BE(i + 20) > w || fh + b.readUInt32BE(i + 24) > h) return false;
    }
    if (type === "IDAT" && size) data = true;
    if (type === "IEND") return data && frames === animation && !size && end + 4 === b.length;
    i = end + 4;
  }
  return false;
}

function jpeg(b) {
  if (b.length < 32 || b.readUInt16BE(0) !== 0xffd8 || b.readUInt16BE(b.length - 2) !== 0xffd9) return false;
  let frame = false;
  for (let i = 2, count = 0; i + 4 < b.length && count++ < 2048;) {
    if (b[i++] !== 0xff) return false;
    while (b[i] === 0xff) i++;
    const marker = b[i++], size = b.readUInt16BE(i);
    if (size < 2 || i + size >= b.length - 2) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (frame || size < 11 || size !== 8 + 3 * b[i + 7] || !fits(b.readUInt16BE(i + 5), b.readUInt16BE(i + 3))) return false;
      frame = true;
    }
    if (marker === 0xda) return frame && size >= 8 && size === 6 + 2 * b[i + 2] &&
      b.indexOf(Buffer.from([0xff, 0xd9]), i + size) === b.length - 2;
    i += size;
  }
  return false;
}

function gif(b) {
  if (b.length < 30 || !["GIF87a", "GIF89a"].includes(b.toString("latin1", 0, 6))) return false;
  const w = b.readUInt16LE(6), h = b.readUInt16LE(8);
  if (!fits(w, h)) return false;
  const palette = flags => flags & 128 ? 6 << (flags & 7) : 0;
  let i = 13 + palette(b[10]), frames = 0;
  while (i < b.length) {
    const marker = b[i++];
    if (marker === 0x3b) return frames > 0 && i === b.length;
    if (marker === 0x21) i++; // Extension label
    else if (marker === 0x2c) {
      if (i + 9 > b.length || !fitsFrames(++frames, w, h)) return false;
      const width = b.readUInt16LE(i + 4), height = b.readUInt16LE(i + 6);
      if (!fits(width, height) || b.readUInt16LE(i) + width > w || b.readUInt16LE(i + 2) + height > h) return false;
      i += 9 + palette(b[i + 8]);
      if (b[i] < 2 || b[i] > 8 || !b[++i]) return false;
    } else return false;
    while (b[i]) i += b[i] + 1;
    if (b[i++] !== 0) return false;
  }
  return false;
}

function webp(b) {
  if (b.length < 26 || tag(b, 0) !== "RIFF" || b.readUInt32LE(4) !== b.length - 8 || tag(b, 8) !== "WEBP") return false;
  return webpChunks(b.subarray(12));
}

// Each animated frame has its own chunk list, with no nested animations.
function webpChunks(b, frameSize = null) {
  let canvas = frameSize, animated = false, animHeader = false, frames = 0, i = 0;
  for (let count = 0; i + 8 <= b.length && count++ < 2048;) {
    const type = tag(b, i), size = b.readUInt32LE(i + 4), p = i + 8;
    i = p + size + (size % 2);
    if (i > b.length || (size % 2 && b[i - 1])) return false;
    let dims;
    if (type === "VP8X") {
      if (frameSize || p !== 8 || size !== 10) return false;
      animated = Boolean(b[p] & 2);
      canvas = [1 + b.readUIntLE(p + 4, 3), 1 + b.readUIntLE(p + 7, 3)];
      if (!fits(...canvas)) return false;
    } else if (type === "ANIM") {
      if (!animated || animHeader || size !== 6) return false;
      animHeader = true;
    } else if (type === "ANMF") {
      if (!animHeader || size <= 16 || !fitsFrames(++frames, ...canvas)) return false;
      const w = 1 + b.readUIntLE(p + 6, 3), h = 1 + b.readUIntLE(p + 9, 3);
      if (2 * b.readUIntLE(p, 3) + w > canvas[0] || 2 * b.readUIntLE(p + 3, 3) + h > canvas[1]) return false;
      if (!webpChunks(b.subarray(p + 16, p + size), [w, h])) return false;
    } else if (type === "VP8L") {
      if (size <= 5 || b[p] !== 0x2f || b[p + 4] & 0xe0) return false;
      const bits = b.readUInt32LE(p + 1);
      dims = [1 + (bits & 16383), 1 + ((bits >>> 14) & 16383)];
    } else if (type === "VP8 ") {
      if (size <= 10 || b[p] & 1 || b.readUIntLE(p + 3, 3) !== 0x2a019d) return false;
      dims = [b.readUInt16LE(p + 6) & 16383, b.readUInt16LE(p + 8) & 16383];
    }
    if (dims) {
      if (animated || frames || !fits(...dims) || (canvas && (dims[0] !== canvas[0] || dims[1] !== canvas[1]))) return false;
      frames++;
    }
  }
  return frames > 0 && i === b.length;
}

const FORMATS = { png, jpeg, gif, webp };
const tooLarge = Symbol("too large");
function imageType(value) {
  const match = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return null;
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length > MAX_FILE) throw tooLarge;
  if (bytes.toString("base64") !== match[2] || !FORMATS[match[1]](bytes)) return null;
  return { bytes, ext: TYPES[match[1]], mime: "image/" + match[1] };
}

function publicLink(value, field) {
  if (!value) return true;
  if (value.length > 200 || !/^https:\/\/[^/?#@:%]+(?::[1-9]\d{0,4})?(?:[/?#].*)?$/.test(value) ||
      /[\s"<>\\]|%(?![0-9a-f]{2})|%(?:00|0a|0d)/i.test(value)) return false;
  const url = new URL(value);
  const host = url.hostname;
  // Require a public DNS name. Reject IP literals, local names and userinfo.
  if (url.username || url.password || url.port || isIP(host) || !host.includes(".") ||
      !/^[a-z]/.test(host.split(".").at(-1)) || /(?:^|\.)helius(?:-rpc)?\./i.test(host) ||
      [...url.searchParams.keys()].some(k => /^(?:api[-_]?key|access[-_]?token|token|password|secret|signature)$/i.test(k)) ||
      /\.(?:localhost|local|localdomain|lan|home|internal|corp|private|intranet|invalid|test|onion|arpa)$/i.test(host) ||
      host.split(".").some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false;
  return !SOCIAL[field] || SOCIAL[field].includes(host.replace(/^www\./, ""));
}

function parse(body) {
  if (typeof body === "string" || Buffer.isBuffer(body)) {
    if (Buffer.byteLength(body) > MAX_BODY) throw tooLarge;
    body = JSON.parse(typeof body === "string" ? body : new TextDecoder("utf-8", { fatal: true }).decode(body));
  }
  if (!body || typeof body !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(body))) return null;
  if (Object.keys(body).some(k => !FIELDS.has(k))) return null;
  const clean = {};
  for (const key of FIELDS) {
    const value = Object.hasOwn(body, key) ? body[key] : "";
    if (typeof value !== "string" || !value.isWellFormed()) return null;
    if (value.length > MAX_BODY) throw tooLarge;
    if (key === "image") { clean.image = value; continue; }
    const text = value.trim();
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(text)) return null;
    if (key === "name" || key === "symbol") {
      if (!text || Buffer.byteLength(text) > (key === "name" ? 32 : 10) || /[\r\n\t]/.test(text)) return null;
      if (key === "symbol" && /[\s/\\"]/.test(text)) return null;
    } else if (key === "description" ? text.length > 500 : !publicLink(text, key)) return null;
    clean[key] = text;
  }
  if (Buffer.byteLength(JSON.stringify(body)) > MAX_BODY) throw tooLarge;
  const file = imageType(clean.image);
  return file ? { clean, file } : null;
}

// Verify a short-lived approval bound to the origin and the entire normalized
// project. The wallet never signs a transaction to publish an image.
function authenticate(headers, body) {
  const time = headers["x-project-time"], signer = headers["x-project-signer"];
  const signature = headers["x-project-signature"];
  if (![time, signer, signature].every(v => typeof v === "string")) return null;
  if (!/^\d{10}$/.test(time) || !/^[0-9a-f]{64}$/.test(signer) || !/^[0-9a-f]{128}$/.test(signature)) return null;
  const age = Math.floor(Date.now() / 1000) - Number(time);
  if (age < -30 || age > 300) return null;
  const digest = createHash("sha256").update(canonical(body)).digest("hex");
  // Use strict Ed25519 for this off-chain proof, rejecting small-order keys.
  const valid = ed25519.verify(Buffer.from(signature, "hex"), approval(headers.origin, time, digest),
    Buffer.from(signer, "hex"), { zip215: false });
  if (!valid) return null;
  return { signer, digest };
}

async function pin(bytes, filename, type, jwt, signal) {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type }), filename);
  form.append("pinataOptions", JSON.stringify({ cidVersion: 1 }));
  const response = await fetch(UPLOAD, {
    method: "POST", redirect: "error", signal,
    headers: { authorization: "Bearer " + jwt, accept: "application/json" }, body: form,
  });
  if (response.status !== 200 || response.redirected || (response.url && response.url !== UPLOAD) ||
      !JSON_TYPE.test(response.headers.get("content-type") || "")) {
    await response.body?.cancel();
    throw Error();
  }
  const parts = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.byteLength) > 2048) throw Error();
    parts.push(chunk);
  }
  const { IpfsHash: cid } = JSON.parse(Buffer.concat(parts).toString("utf8"));
  if (typeof cid !== "string" || !pinned(IPFS + cid)) throw Error();
  return IPFS + cid;
}

async function upload({ clean, file }, jwt) {
  const signal = AbortSignal.timeout(25000);
  const image = await pin(file.bytes, "image." + file.ext, file.mime, jwt, signal);
  const { name, symbol, description, website, twitter, telegram } = clean;
  const links = Object.fromEntries(Object.entries({ website, twitter, telegram }).filter(([, link]) => link));
  const metadata = { name, symbol, description, image, showName: true, ...links,
    ...(website && { external_url: website }),
    extensions: links, properties: { category: "image", files: [{ uri: image, type: file.mime }] } };
  const uri = await pin(JSON.stringify(metadata), "metadata.json", "application/json", jwt, signal);
  if (uri === image) throw Error();
  return { uri, image };
}

// Retries or replayed approvals for a project share a single pair of pins.
// Retain only the digest and public result, never the uploaded file or JWT.
const recent = new Map();
function publish(data, jwt, digest) {
  const now = Date.now();
  for (const [hash, entry] of recent) if (entry.until <= now) recent.delete(hash);
  if (recent.has(digest)) return recent.get(digest).result;
  if (recent.size >= 256) throw Error();
  const result = upload(data, jwt).catch(() => { recent.delete(digest); return null; });
  recent.set(digest, { result, until: now + WINDOW });
  return result;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const fail = (status, error) => res.status(status).json({ error });
  const h = req.headers;
  res.setHeader("Vary", "Origin");
  if (h.host !== HOST || !ORIGINS.has(h.origin) ||
      (h["sec-fetch-site"] && !["same-origin", "same-site"].includes(h["sec-fetch-site"]))) {
    return fail(403, "Origin refused.");
  }
  if (h.origin !== "https://" + HOST) {
    res.setHeader("Access-Control-Allow-Origin", h.origin);
    if (req.method === "OPTIONS" && h["access-control-request-method"] === "POST") {
      res.setHeader("Access-Control-Allow-Methods", "POST");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Project-Time, X-Project-Signer, X-Project-Signature");
      res.setHeader("Access-Control-Max-Age", "600");
      return res.status(204).end();
    }
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return fail(405, "Use POST.");
  }
  if (!JSON_TYPE.test(h["content-type"] || "") || (h["content-encoding"] && h["content-encoding"] !== "identity")) {
    return fail(415, "Expected JSON.");
  }
  const release = admit(client(req));
  if (typeof release !== "function") {
    res.setHeader("Retry-After", release === 429 ? "600" : "5");
    return fail(release, "Upload limit reached. Try again later.");
  }
  try {
    let data;
    try {
      const length = h["content-length"];
      if (length != null && !/^\d+$/.test(length)) throw Error();
      if (Number(length) > MAX_BODY) throw tooLarge;
      data = parse(req.body);
    } catch (e) {
      if (e === tooLarge) return fail(413, "Upload too large.");
    }
    if (!data) return fail(400, "Invalid project details or image.");
    let auth;
    try { auth = authenticate(h, data.clean); } catch {}
    if (!auth) return fail(401, "A current project approval is required.");
    const jwt = process.env.PINATA_JWT?.trim();
    if (!jwt) return fail(503, "Project storage is unavailable.");
    const free = admit("account:" + auth.signer, false);
    if (typeof free !== "function") {
      res.setHeader("Retry-After", free === 429 ? "600" : "5");
      return fail(free, "Upload limit reached. Try again later.");
    }
    let value;
    try { value = await publish(data, jwt, auth.digest); } catch {}
    finally { free(); }
    if (!value) return fail(502, "Could not store the project.");
    return res.status(200).json(value);
  } finally {
    release();
  }
}
