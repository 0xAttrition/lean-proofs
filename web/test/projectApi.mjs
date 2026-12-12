// Offline only. Every request, including upstream errors, goes through this mock.
import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { canonical, approval, uploadProject, uploadHeaders } from "../src/projectUpload.js";
import handler from "../api/project.js";

const HOST = "launch.leanclient.app";
const AMM = "https://amm.leanclient.app";
const PIN = "https://api.pinata.cloud/pinning/pinFileToIPFS";
const IPFS = "https://gateway.pinata.cloud/ipfs/";
const pin = { uri: IPFS + "bafybei" + "b".repeat(52), image: IPFS + "bafkrei" + "a".repeat(52) };
const success = (_, options) => Response.json({ IpfsHash: pin[options.body.get("file").type === "application/json" ? "uri" : "image"].slice(IPFS.length) });

// Exercise the public contract using disposable, in-memory Ed25519 fixtures.
function approve(body, origin, identity = generateKeyPairSync("ed25519")) {
  const time = String(Math.floor(Date.now()/1000));
  const digest = createHash("sha256").update(canonical(body)).digest("hex");
  return {
    "x-project-time": time,
    "x-project-signer": Buffer.from(identity.publicKey.export({ format:"jwk" }).x, "base64url").toString("hex"),
    "x-project-signature": sign(null, approval(origin, time, digest), identity.privateKey).toString("hex"),
  };
}
// Tiny test images. Include lossy, lossless and animated WebP.
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const jpeg = "/9j/4AAQSkZJRgABAQAAAAAAAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AZb//2Q==";
const gif = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const webp = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
const lossless = "UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
const animated = "UklGRoYAAABXRUJQVlA4WAoAAAACAAAAAAAAAAAAQU5JTQYAAAD/////AABBTk1GKgAAAAAAAAAAAAAAAAAAAPQBAAJWUDhMEQAAAC8AAAAAB9D//ve//4GI6H8AAEFOTUYoAAAAAAAAAAAAAAAAAAAA9AEAAFZQOEwPAAAALwAAAAAHEP2P/gciov8BAA==";
const data = (type, encoded) => "data:image/" + type + ";base64," + encoded;
const project = { name: "Example", symbol: "EX", image: data("png", png) };


const original = globalThis.fetch;
const calls = [];
let upstream;
process.env.PINATA_JWT = "offline-only";
globalThis.fetch = async (...args) => {
  calls.push(args);
  return upstream(...args);
};
after(() => { globalThis.fetch = original; });
let clock = Date.now();
beforeEach(t => {
  clock += 601000;
  t.mock.method(Date, "now", () => clock);
  calls.length = 0;
  upstream = success;
});

let client = 0;
async function request(body = project, { ip = "198.51.100." + ++client, method = "POST", headers = {}, signed = true, identity } = {}) {
  const auth = {};
  if (signed) {
    try {
      const doc = typeof body === "string" || Buffer.isBuffer(body) ? JSON.parse(String(body)) : body;
      Object.assign(auth, approve(doc, headers.origin || "https://" + HOST, identity));
    } catch {} // malformed request
  }
  const res = {
    end() {},
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.code = code; return this; },
    json(value) { this.value = value; },
  };
  await handler({
    method, body,
    headers: {
      host: HOST, origin: "https://" + HOST, "content-type": "application/json",
      "sec-fetch-site": "same-origin", "x-vercel-forwarded-for": ip, ...auth, ...headers,
    },
  }, res);
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.headers["x-content-type-options"], "nosniff");
  assert.equal(res.headers["access-control-allow-origin"], headers.origin && headers.origin !== "https://" + HOST && res.code !== 403 ? headers.origin : undefined);
  return res;
}

async function reject(body, code = 400, options) {
  const before = calls.length;
  const r = await request(body, options);
  assert.equal(r.code, code);
  assert.deepEqual(Object.keys(r.value), ["error"]);
  assert.equal(calls.length, before);
  return r;
}

test("pins only typed artwork then standard metadata, caches retries and returns just the URLs", async () => {
  const full = {
    ...project, name: "é".repeat(16), symbol: "é".repeat(5), description: "b".repeat(500),
    website: "https://example.com/" + "p".repeat(180), twitter: "https://x.com/author", telegram: "https://t.me/launch",
  };
  for (const form of [
    { ...full, description: " \n" + full.description + " ", name: "  " + full.name, symbol: full.symbol + " " },
    JSON.stringify(full), Buffer.from(JSON.stringify(full)), Object.assign(Object.create(null), full),
  ]) {
    const r = await request(form, { headers: { "content-type":"application/json; charset=UTF-8", authorization:"omit", cookie:"omit" } });
    assert.equal(r.code, 200);
    assert.deepEqual(r.value, pin);
  }
  assert.equal(calls.length, 2);
  for (const [url, options] of calls) {
    assert.equal(url, PIN);
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok(options.headers.authorization === "Bearer offline-only");
    assert.deepEqual(Object.keys(options.headers).sort(), ["accept","authorization"]);
    assert.deepEqual([...options.body.keys()], ["file","pinataOptions"]);
    assert.deepEqual(JSON.parse(options.body.get("pinataOptions")), {cidVersion:1});
  }
  const [art, json] = calls.map(([,opts]) => opts.body.get("file"));
  assert.equal(art.type, "image/png");
  assert.equal(art.name, "image.png");
  assert.equal(Buffer.from(await art.arrayBuffer()).toString("base64"), png);
  assert.equal(json.type, "application/json");
  assert.equal(json.name, "metadata.json");
  const {website,twitter,telegram} = full;
  assert.deepEqual(JSON.parse(await json.text()), { ...full, image:pin.image, showName:true, external_url:website,
    extensions:{website,twitter,telegram}, properties:{category:"image",files:[{uri:pin.image,type:"image/png"}]} });
});

test("pins PNG, JPEG, GIF and WebP with the matching file extension and MIME type", async () => {
  for (const [type, fixture] of [["png", png], ["jpeg", jpeg], ["gif", gif], ["webp", webp], ["webp", lossless], ["webp", animated]]) {
    const r = await request({ ...project, image:data(type,fixture) });
    assert.equal(r.code, 200, type);
    assert.deepEqual(r.value, pin);
    const art = calls.at(-2)[1].body.get("file");
    assert.equal(art.type, "image/" + type);
    assert.equal(art.name, "image." + (type === "jpeg" ? "jpg" : type));
    assert.equal(Buffer.from(await art.arrayBuffer()).toString("base64"), fixture);
  }
});

test("allows the intended cross-origin preflights and requires an exact short-lived approval", async () => {
  for (const origin of [AMM,"https://leanclient.app","https://www.leanclient.app"]) {
    const headers = {origin,"sec-fetch-site":"same-site"};
    const options = await request(null, {method:"OPTIONS",headers:{...headers,"access-control-request-method":"POST"}});
    assert.equal(options.code,204);
    assert.equal(options.headers["access-control-allow-methods"],"POST");
    assert.equal(options.headers["access-control-allow-credentials"],undefined);
    assert.equal((await request(project,{headers})).code,200);
  }
  await reject(project, 401, {signed:false});
  const auth = approve(project, AMM);
  await reject(project,401,{headers:auth});
  const headers = { ...auth, origin:AMM };
  await reject({...project, symbol:"XX"},401,{headers});
  await reject({...project, image:data("gif",gif)},401,{headers});
  await reject(project,401,{headers:{...headers,"x-project-signer":"0".repeat(64)}});
  await reject(project,401,{headers:{...headers,"x-project-signature":"a".repeat(128)}});
  await reject(project,401,{headers:{...headers,
    "x-project-signer":"01"+"00".repeat(31), "x-project-signature":"01"+"00".repeat(63)}});
  clock += 301000;
  await reject(project,401,{headers});
  delete process.env.PINATA_JWT;
  try { await reject(project,503); } finally { process.env.PINATA_JWT = "offline-only"; }
});

test("AMM and Launch browser requests match the signed endpoint contract", async () => {
  const identity = generateKeyPairSync("ed25519");
  const user = { toBytes: () => Buffer.from(identity.publicKey.export({ format:"jwk" }).x,"base64url") };
  const feature = {signMessage: async ({message}) => [{signedMessage:message,signature:sign(null,message,identity.privateKey)}]};
  const auth = {user, account:{}, wallet:{features:{"solana:signMessage":feature}}};
  for (const origin of [AMM,"https://" + HOST,"https://leanclient.app","https://www.leanclient.app"]) {
    const payload = {...project,description:origin};
    const actual = await uploadProject(payload, (doc,site) => uploadHeaders(doc,auth,site), async (url, init) => {
      assert.equal(url, "https://" + HOST + "/project");
      assert.equal(init.redirect, "error");
      assert.equal(init.credentials, "omit");
      const site = origin === "https://" + HOST ? "same-origin" : "same-site";
      const response = await request(init.body, {signed:false, headers:{...init.headers, origin,"sec-fetch-site":site}});
      return Response.json(response.value,{status:response.code});
    },origin);
    assert.deepEqual(actual, pin);
  }
  assert.equal(calls.length,8);
});

test("requires an exact Launch host and origin and JSON POST", async () => {
  for (const method of ["GET", "OPTIONS", "PUT", "PATCH"]) {
    const r = await reject(project, 405, { method });
    assert.equal(r.headers.allow, "POST");
  }
  for (const headers of [
    { host: "other.example.org" }, { host: HOST + ".example.org" }, { origin: undefined }, { origin: "null" },
    { origin: "https://" + HOST + ".example.org" }, { origin: "http://" + HOST }, { "sec-fetch-site": "cross-site" },
  ]) await reject(project, 403, { headers });
  for (const headers of [
    { "content-type": undefined }, { "content-type": "text/plain" }, { "content-type": "application/jsonp" },
    { "content-type": "application/json;charset=utf-16" }, { "content-encoding": "gzip" },
  ]) await reject(project, 415, { headers });
  await reject(project, 400, { headers: { "content-length": "42x" } });
  await reject(project, 413, { headers: { "content-length": "1500001" } });
  await reject(" ".repeat(1_500_001), 413);
  await reject({ ...project, description: " ".repeat(1_500_000) }, 413);
});

test("rejects malformed JSON, unexpected properties, missing fields and invalid or overlong text", async () => {
  for (const bad of [
    "null", "[]", "{", Buffer.from([0xff]), true, 123, [], null, {},
    JSON.stringify(project).slice(0, -1) + ',"__proto__":{}}',
  ]) await reject(bad);
  for (const field of [...Object.keys(project), "website", "description", "twitter", "telegram"]) {
    await reject({ ...project, [field]: null });
    await reject({ ...project, [field]: ["value"] });
  }
  for (const field of ["name", "symbol", "image"]) {
    const body = { ...project };
    delete body[field];
    await reject(body);
    await reject({ ...body, [field]: "  " });
  }
  for (const fields of [
    { uri: pin.uri }, { wallet: "extra" }, { constructor: "x" }, { name: "é".repeat(16) + "x" },
    { symbol: "é".repeat(5) + "x" }, { name: "one\nline" }, { name: "x\u0000" }, { symbol: "A B" },
    { symbol: 'a"b' }, { symbol: "x/y" }, { symbol: "y\\z" }, { description: "\ud800" },
    { name: "one\u202etwo" }, { description: "a".repeat(501) }, { description: "😀".repeat(251) },
  ]) await reject({ ...project, ...fields });
});

test("allows public HTTPS websites and the declared social domains only", async () => {
  for (const twitter of ["https://twitter.com/user", "https://www.x.com/user"]) {
    const r = await request({ ...project, twitter, website: " https://example.org/path?x=a%20b ", telegram: "https://www.t.me/group" });
    assert.equal(r.code, 200);
    assert.equal(JSON.parse(await calls.at(-1)[1].body.get("file").text()).website, "https://example.org/path?x=a%20b");
  }
  for (const website of [
    "http://example.org", "https://", "https:///example.org", "javascript:0", "https://example.org:99999",
    "https://example.org:8080", "https://example.org/?access_token=", "https://example.org/?api%2Dkey=",
    "https://example.org:", "https://example.org:0", "https://user:pass@example.org", "https://@example.org",
    "https://example.org\\@site.com", "https://example.org/a b", "https://example.org/%xx", "https://example.org/%0a",
    "https://a_.net", "https://a..net", "https://example.org/" + "p".repeat(181), "https://localhost",
    "https://a.localhost", "https://router.lan", "https://db.internal", "https://x.local", "https://localhost.",
    "https://127.0.0.1", "https://127.1", "https://0x7f000001", "https://%31%32%37.0.0.1", "https://[::1]",
  ]) await reject({ ...project, website });
  for (const fields of [
    { twitter: "https://x.com.example.org/user" }, { twitter: "https://twitter.com:5555/user" },
    { twitter: "https://x.com@evil.org" }, { twitter: "https://other.twitter.com/user" },
    { telegram: "https://example.org/t.me" }, { telegram: "https://t.me.example.org" },
  ]) await reject({ ...project, ...fields });
});

function edited(bytes, edit) {
  const b = Buffer.from(bytes, "base64");
  edit(b);
  return b.toString("base64");
}

test("enforces canonical data URLs, magic, framing and image bounds", async () => {
  for (const image of [
    data("svg+xml", png), data("jpg", jpeg), data("jpeg", png), data("png", gif), data("webp", png),
    data("gif", webp), data("png", png.slice(0, -1)), data("gif", gif + "="), data("png", png + "\n"),
    data("png", png.slice(0, -2) + "J="), data("png", edited(png, b => b[45] ^= 1)),
    data("png", edited(png, b => { b.writeUInt32BE(4097, 16); b.writeUInt32BE(crc32(b.subarray(12, 29)), 29); })),
    data("jpeg", edited(jpeg, b => b[b.length - 1] = 0)), data("jpeg", edited(jpeg, b => b[b.indexOf(Buffer.from([255, 192])) + 7] = 32)),
    data("gif", edited(gif, b => b[6] = 0)), data("gif", edited(gif, b => b[b.length - 1] = 0)),
    data("webp", edited(webp, b => b[4]++)), data("webp", edited(lossless, b => b[21] = b[22] = 255)),
    data("webp", edited(animated, b => b[b.indexOf("ANMF") + 8] = 1)),
    "https://example.org/image.png", project.image + " ", project.image.replace(";base64,", ";charset=UTF-8;base64,"),
  ]) await reject({ ...project, image });
});

test("accepts exactly 1 MB of PNG and rejects a single extra byte", async () => {
  const padded = n => {
    const original = Buffer.from(png, "base64");
    const extra = Buffer.alloc(n - original.length);
    extra.writeUInt32BE(extra.length - 12);
    extra.write("teSt", 4);
    extra.writeUInt32BE(crc32(extra.subarray(4, -4)), extra.length - 4);
    const body = Buffer.concat([original.subarray(0, -12), extra, original.subarray(-12)]);
    return { ...project, image: data("png", body.toString("base64")) };
  };
  assert.equal((await request(padded(1_000_000))).code, 200);
  await reject(padded(1_000_001), 413);
});

async function failure(mock) {
  upstream = mock;
  const r = await request();
  assert.equal(r.code, 502);
  assert.deepEqual(r.value, { error: "Could not store the project." });
}

test("validates both Pinata IDs, stops after bad artwork and refuses partial publication", async () => {
  for (const value of [null, {}, {IpfsHash:["x"]}, {IpfsHash:pin.uri}, {IpfsHash:"Qm"+"O".repeat(44)},
    {IpfsHash:"baf"+"9".repeat(56)}, {IpfsHash:pin.image.slice(IPFS.length)+"?a"}]) {
    const n=calls.length;
    await failure(() => Response.json(value));
    assert.equal(calls.length,n+1);
  }
  const n=calls.length;
  await failure((url,opts) => calls.length===n+1 ? success(url,opts) : Response.json({error:"opaque"},{status:403}));
  assert.equal(calls.length,n+2);
});

test("hides upstream failure details and refuses redirects and oversized responses", async () => {
  for (const mock of [
    () => { throw new Error("opaque"); }, () => Response.json({ reason: "opaque" }, { status: 429 }),
    () => Response.redirect("https://example.org"), () => new Response(JSON.stringify(pin)),
    () => Response.json({ ...pin, other: "x".repeat(2048) }),
    () => new Response("{", { headers: { "content-type": "application/json" } }),
    () => Object.defineProperty(Response.json(pin), "url", { value: AMM + "/other" }),
    () => Object.defineProperty(Response.json(pin), "redirected", { value: true }),
  ]) await failure(mock);
});

test("limits unsuccessful submissions too and expires the per-address budget after ten minutes", async t => {

  const ip = "203.0.113.100";
  for (let i = 0; i < 10; i++) await reject({}, 400, { ip, headers: { "x-forwarded-for": "203.0.113." + i } });
  const blocked = await reject(project, 429, { ip });
  assert.equal(blocked.headers["retry-after"], "600");
  assert.equal((await request()).code, 200);
  clock += 599_999;
  await reject(project, 429, { ip });
  clock++;
  assert.equal((await request(project, { ip })).code, 200);
});

test("simultaneous uploads share an IPv6 /64 budget and release their slots on failures", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  upstream = async () => { await gate; throw new Error("opaque"); };
  const a = request(project, { ip: "2001:db8::1" });
  const b = request(project, { ip: "2001:0db8:0000:0000:aa:bb:cc:dd" });
  try {
    assert.equal(calls.length, 1);
    await reject(project, 429, { ip: "2001:db8::f" });
  } finally {
    release();
  }
  assert.deepEqual((await Promise.all([a, b])).map(r => r.code), [502, 502]);
  upstream = success;
  assert.equal((await request(project, { ip: "2001:db8::f" })).code, 200);
});

test("bounds concurrent work across clients and recovers after successful uploads", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  upstream = async (...args) => { await gate; return success(...args); };
  const pending = Array.from({ length: 16 }, (_,i) => request({...project, symbol:"EX"+i}));
  try {
    assert.equal(calls.length, 16);
    await reject(project, 503);
  } finally {
    release();
  }
  assert.ok((await Promise.all(pending)).every(r => r.code === 200));
  assert.equal((await request()).code, 200);
});


test("limits a single signer across different IP addresses", async () => {
  const identity = generateKeyPairSync("ed25519");
  for (let i=0; i<10; i++) assert.equal((await request(project,{identity})).code,200);
  await reject(project,429,{identity});
});
