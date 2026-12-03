// Hangar — downloader de jogos headless para umbrelOS
// Lê fontes de download (formato JSON compatível com o Hydra Launcher), permite buscar,
// e baixa via aria2 (torrent/magnet/HTTP) direto para uma pasta da rede.

import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || "/data";
const DOWNLOAD_ROOT = process.env.DOWNLOAD_DIR || "/downloads";
const GAMES_SUBDIR = process.env.GAMES_SUBDIR ?? "Jogos";
const GAMES_DIR = path.join(DOWNLOAD_ROOT, GAMES_SUBDIR);
const BT_PORT = Number(process.env.BT_PORT || 6885);
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT_DOWNLOADS || 2);
const SEED_TIME_MIN = Number(process.env.SEED_TIME_MINUTES || 0);
const MAX_DOWNLOAD_LIMIT = process.env.MAX_DOWNLOAD_LIMIT || "0"; // ex: "5M"
const REFRESH_HOURS = Number(process.env.SOURCES_REFRESH_HOURS || 24);
const ARIA2_PORT = 6800;
const ARIA2_SECRET = crypto.randomBytes(16).toString("hex");

const SOURCES_DIR = path.join(DATA_DIR, "sources");
const SOURCES_FILE = path.join(DATA_DIR, "sources.json");
const NAMES_FILE = path.join(DATA_DIR, "download-names.json");
const SESSION_FILE = path.join(DATA_DIR, "aria2.session");

// ---------------------------------------------------------------- util

const log = (...a) => console.log(new Date().toISOString(), ...a);

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fsp.readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(file, data) {
  const tmp = file + ".tmp";
  await fsp.writeFile(tmp, JSON.stringify(data));
  await fsp.rename(tmp, file);
}

const normalize = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function sanitizeFolder(name) {
  const clean = String(name || "download")
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 120);
  return clean || "download";
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Tira versão, grupo de repack, edição etc. para achar o jogo "de verdade". */
function cleanTitle(raw) {
  let s = String(raw || "");
  // nomes estilo scene: Jogo.Nome.v1.2-GRUPO
  if (!/\s/.test(s) && /[._]/.test(s)) s = s.replace(/-[A-Za-z0-9]+$/, "").replace(/[._]v\d[\d._]*/gi, " ").replace(/[._]/g, " ");
  s = s
    .replace(/[®™©]/g, "")
    .replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, " ")
    .split(/\s+\+\s+|\s+[–—]\s+|\s+-\s+(?=v?\d|build|update|repack|multi)/i)[0]
    .replace(/\b(v|ver\.?|version)\s?\d[\w.\-]*/gi, " ")
    .replace(/\bbuild\s?\d+\b/gi, " ")
    .replace(/\b(repack|multi\d*|x64|x86|goty|dlcs?|update\s?\d*|portable|ost|fitgirl|dodi|elamigos|kaoskrew|steamrip|codex|plaza|skidrow|tenoke|rune|empress|flt|razor1911)\b/gi, " ")
    .replace(/\b(deluxe|ultimate|complete|definitive|gold|premium|game of the year|digital|enhanced|anniversary|collector'?s|special|standard)\s+edition\b/gi, " ")
    .replace(/\bdirector'?s cut\b|\bedition\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/[\s:,;\-–—]+$/, "")
    .trim();
  return s || String(raw || "").trim();
}

const gameKey = (title) => normalize(cleanTitle(title));

// ------------------------------------------------------------- sources

/** @type {{id:string,name:string,url:string|null,file?:string,count:number,updatedAt:string|null,error:string|null}[]} */
let sources = [];
/** índice em memória: { sourceId, sourceName, title, uris, fileSize, uploadDate, key } */
let index = [];

async function loadSources() {
  sources = await readJson(SOURCES_FILE, []);
  await rebuildIndex();
}

async function rebuildIndex() {
  const next = [];
  for (const src of sources) {
    const data = await readJson(path.join(SOURCES_DIR, src.id + ".json"), null);
    if (!data?.downloads) continue;
    for (const d of data.downloads) {
      if (!d?.title || !Array.isArray(d.uris) || d.uris.length === 0) continue;
      next.push({
        sourceId: src.id,
        sourceName: src.name,
        title: String(d.title),
        uris: d.uris.filter((u) => typeof u === "string"),
        fileSize: d.fileSize ?? null,
        uploadDate: d.uploadDate ?? null,
        key: normalize(d.title),
        gkey: gameKey(d.title),
        game: cleanTitle(d.title),
      });
    }
  }
  index = next;
  log(`índice: ${index.length} itens de ${sources.length} fonte(s)`);
}

// Sites atrás do Cloudflare recusam pedidos que não parecem vir de um navegador.
const BROWSER_HEADERS = {
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  accept: "application/json,text/plain,*/*",
  "accept-language": "pt-BR,pt;q=0.9,en;q=0.8",
};

/** Confere se o JSON está no formato de fonte (name + downloads[]). */
function validateSource(data) {
  if (!data || typeof data.name !== "string" || !Array.isArray(data.downloads)) {
    throw new Error("JSON não está no formato de fonte esperado (name + downloads[])");
  }
  return data;
}

async function fetchSource(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(60_000),
    headers: BROWSER_HEADERS,
  });
  if (res.status === 403 || res.status === 503) {
    throw new Error(
      `O site recusou o acesso do servidor (HTTP ${res.status}). Abra o link no navegador, salve o arquivo e use "Importar arquivo".`
    );
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    if (/<html/i.test(text)) {
      throw new Error('O site respondeu com uma página em vez do JSON (provável verificação anti-robô). Use "Importar arquivo".');
    }
    throw new Error("A resposta não é um JSON válido");
  }
  return validateSource(data);
}

async function addSource(url) {
  if (!/^https?:\/\//i.test(url)) throw new Error("URL precisa começar com http(s)://");
  if (sources.some((s) => s.url === url)) throw new Error("Essa fonte já foi adicionada");
  const data = await fetchSource(url);
  const id = crypto.createHash("sha1").update(url).digest("hex").slice(0, 10);
  await writeJson(path.join(SOURCES_DIR, id + ".json"), data);
  const src = {
    id,
    name: data.name,
    url,
    count: data.downloads.length,
    updatedAt: new Date().toISOString(),
    error: null,
  };
  sources.push(src);
  await writeJson(SOURCES_FILE, sources);
  await rebuildIndex();
  return src;
}

/** Importa uma fonte enviada como arquivo (não se atualiza sozinha). */
async function importSource(fileName, text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("O arquivo não é um JSON válido");
  }
  validateSource(data);
  const id = crypto.createHash("sha1").update("file:" + data.name).digest("hex").slice(0, 10);
  await writeJson(path.join(SOURCES_DIR, id + ".json"), data);
  const src = {
    id,
    name: data.name,
    url: null,
    file: fileName,
    count: data.downloads.length,
    updatedAt: new Date().toISOString(),
    error: null,
  };
  const i = sources.findIndex((s) => s.id === id);
  if (i >= 0) sources[i] = src;
  else sources.push(src);
  await writeJson(SOURCES_FILE, sources);
  await rebuildIndex();
  return src;
}

async function removeSource(id) {
  sources = sources.filter((s) => s.id !== id);
  await fsp.rm(path.join(SOURCES_DIR, id + ".json"), { force: true });
  await writeJson(SOURCES_FILE, sources);
  await rebuildIndex();
}

let refreshing = false;
async function refreshSources() {
  if (refreshing) return;
  refreshing = true;
  try {
    for (const src of sources) {
      if (!src.url) continue; // fontes importadas de arquivo não têm link
      try {
        const data = await fetchSource(src.url);
        await writeJson(path.join(SOURCES_DIR, src.id + ".json"), data);
        Object.assign(src, {
          name: data.name,
          count: data.downloads.length,
          updatedAt: new Date().toISOString(),
          error: null,
        });
      } catch (e) {
        src.error = String(e.message || e);
        log(`falha ao atualizar ${src.url}: ${src.error}`);
      }
    }
    await writeJson(SOURCES_FILE, sources);
    await rebuildIndex();
  } finally {
    refreshing = false;
  }
}

/** Agrupa itens (várias versões/fontes) por jogo. */
function groupItems(items, limit) {
  const groups = new Map();
  for (const it of items) {
    let g = groups.get(it.gkey);
    if (!g) groups.set(it.gkey, (g = { key: it.gkey, title: it.game, options: [], latest: "" }));
    g.options.push(it);
    if (String(it.uploadDate || "") > g.latest) g.latest = String(it.uploadDate || "");
  }
  return [...groups.values()].slice(0, limit).map((g) => ({
    key: g.key,
    title: g.title,
    count: g.options.length,
    latest: g.latest || null,
    sizes: [...new Set(g.options.map((o) => o.fileSize).filter(Boolean))].slice(0, 3),
  }));
}

function search(q, limit = 60) {
  const tokens = normalize(q).split(" ").filter(Boolean);
  if (!tokens.length) return [];
  const hits = index.filter((it) => tokens.every((t) => it.key.includes(t)));
  hits.sort((a, b) => {
    const qa = a.gkey.startsWith(tokens[0]) ? 0 : 1;
    const qb = b.gkey.startsWith(tokens[0]) ? 0 : 1;
    if (qa !== qb) return qa - qb;
    return String(b.uploadDate || "").localeCompare(String(a.uploadDate || ""));
  });
  return groupItems(hits, limit);
}

function recent(limit = 30) {
  const sorted = [...index].sort((a, b) =>
    String(b.uploadDate || "").localeCompare(String(a.uploadDate || ""))
  );
  return groupItems(sorted, limit);
}

function gameOptions(key) {
  return index
    .filter((it) => it.gkey === key)
    .sort((a, b) => String(b.uploadDate || "").localeCompare(String(a.uploadDate || "")))
    .map(({ key: _k, gkey: _g, ...rest }) => rest);
}

// ---------------------------------------------------------------- capas (Steam)

const STEAM_CDN = "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps";
const META_FILE = path.join(DATA_DIR, "meta.json");
const COVERS_DIR = path.join(DATA_DIR, "covers");
const DETAILS_DIR = path.join(DATA_DIR, "details");
const DAY = 86_400_000;

/** key -> { appid, name, assetBase, at } (appid null = não achou) */
let meta = {};
let metaDirty = false;
setInterval(() => {
  if (metaDirty) { metaDirty = false; writeJson(META_FILE, meta).catch(() => {}); }
}, 5000).unref();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let steamChain = Promise.resolve();
/** fila única para não estourar o limite da Steam */
function steamQueue(fn) {
  const p = steamChain.then(fn, fn);
  steamChain = p.catch(() => {}).then(() => sleep(400));
  return p;
}

async function steamJson(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(15_000),
    headers: { "user-agent": "Hangar/1.0", "accept-language": "pt-BR" },
  });
  if (!res.ok) throw new Error(`Steam HTTP ${res.status}`);
  return res.json();
}

function similarity(a, b) {
  a = normalize(a); b = normalize(b);
  if (a === b) return 1;
  const ta = new Set(a.split(" ")), tb = b.split(" ");
  const inter = tb.filter((x) => ta.has(x)).length;
  return inter / Math.max(ta.size, tb.length);
}

const inflight = new Map();
async function resolveMeta(title) {
  const key = gameKey(title);
  if (!key) return { key, appid: null };
  const cached = meta[key];
  if (cached && (cached.appid || Date.now() - cached.at < 7 * DAY)) return { key, ...cached };
  if (inflight.has(key)) return inflight.get(key);
  const p = steamQueue(async () => {
    const term = cleanTitle(title);
    const data = await steamJson(
      `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&l=brazilian&cc=BR`
    );
    let best = null, bestScore = 0;
    for (const it of data.items || []) {
      if (it.type && it.type !== "app") continue;
      const sc = similarity(term, it.name);
      if (sc > bestScore) { best = it; bestScore = sc; }
    }
    const entry = best && bestScore >= 0.5
      ? {
          appid: best.id,
          name: best.name,
          assetBase: String(best.tiny_image || "").replace(/[^/]*$/, ""),
          at: Date.now(),
        }
      : { appid: null, at: Date.now() };
    meta[key] = entry;
    metaDirty = true;
    return { key, ...entry };
  })
    .catch((e) => { log("steam:", e.message); return { key, appid: null }; })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

function publicMeta(m) {
  if (!m?.appid) return { key: m?.key, appid: null };
  return {
    key: m.key,
    appid: m.appid,
    name: m.name,
    cover: `/covers/${m.appid}/cover`,
    hero: `/covers/${m.appid}/hero`,
    header: `/covers/${m.appid}/header`,
  };
}

const stripHtml = (h) =>
  String(h || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(li|p|ul)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();

async function getDetails(appid) {
  const file = path.join(DETAILS_DIR, appid + ".json");
  const st = await fsp.stat(file).catch(() => null);
  if (st && Date.now() - st.mtimeMs < 7 * DAY) return readJson(file, null);
  try {
    const raw = await steamQueue(() =>
      steamJson(`https://store.steampowered.com/api/appdetails?appids=${appid}&l=brazilian&cc=BR`)
    );
    const d = raw?.[appid]?.success ? raw[appid].data : null;
    const out = d && {
      name: d.name,
      description: stripHtml(d.short_description),
      genres: (d.genres || []).map((g) => g.description),
      releaseDate: d.release_date?.date || null,
      developers: d.developers || [],
      publishers: d.publishers || [],
      metacritic: d.metacritic?.score ?? null,
      headerImage: d.header_image || null,
      background: d.background_raw || d.background || null,
      screenshots: (d.screenshots || []).slice(0, 8).map((s) => ({ thumb: s.path_thumbnail, full: s.path_full })),
      requirements: stripHtml(d.pc_requirements?.minimum).replace(/^(mínimos|minimum):?\s*/i, ""),
      steamUrl: `https://store.steampowered.com/app/${appid}`,
    };
    await writeJson(file, out ?? null);
    return out;
  } catch (e) {
    log("steam details:", e.message);
    return st ? readJson(file, null) : null;
  }
}

const coverInflight = new Map();
async function getCover(appid, kind) {
  const file = path.join(COVERS_DIR, `${appid}-${kind}.jpg`);
  if (fs.existsSync(file)) return file;
  const miss = file + ".miss";
  const ms = await fsp.stat(miss).catch(() => null);
  if (ms && Date.now() - ms.mtimeMs < DAY) return null;
  const id = `${appid}-${kind}`;
  if (coverInflight.has(id)) return coverInflight.get(id);
  const p = (async () => {
    const base = Object.values(meta).find((m) => m.appid === appid)?.assetBase;
    const candidates = (names) => [
      ...names.map((n) => `${STEAM_CDN}/${appid}/${n}`),
      ...(base && !base.endsWith(`/apps/${appid}/`) ? names.map((n) => base + n) : []),
    ];
    let urls =
      kind === "cover" ? candidates(["library_600x900_2x.jpg", "library_600x900.jpg"])
      : kind === "hero" ? candidates(["library_hero.jpg"])
      : candidates(["header.jpg"]);
    let fallbacks = null;
    for (let i = 0; ; i++) {
      if (i >= urls.length) {
        if (fallbacks) break;
        const d = await getDetails(appid);
        fallbacks = kind === "hero" ? [d?.background, d?.headerImage] : [d?.headerImage];
        urls = urls.concat(fallbacks.filter(Boolean));
        if (i >= urls.length) break;
      }
      try {
        const res = await fetch(urls[i], { signal: AbortSignal.timeout(20_000) });
        const type = res.headers.get("content-type") || "";
        if (!res.ok || !type.startsWith("image/")) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 2000) continue;
        await fsp.writeFile(file, buf);
        return file;
      } catch { /* tenta o próximo */ }
    }
    await fsp.writeFile(miss, "");
    return null;
  })().finally(() => coverInflight.delete(id));
  coverInflight.set(id, p);
  return p;
}

// ---------------------------------------------------------------- aria2

let aria2Proc = null;

function startAria2() {
  if (!fs.existsSync(SESSION_FILE)) fs.writeFileSync(SESSION_FILE, "");
  const args = [
    "--enable-rpc",
    `--rpc-listen-port=${ARIA2_PORT}`,
    `--rpc-secret=${ARIA2_SECRET}`,
    "--rpc-listen-all=false",
    `--dir=${GAMES_DIR}`,
    `--input-file=${SESSION_FILE}`,
    `--save-session=${SESSION_FILE}`,
    "--save-session-interval=30",
    "--force-save=false",
    "--continue=true",
    `--max-concurrent-downloads=${MAX_CONCURRENT}`,
    `--max-overall-download-limit=${MAX_DOWNLOAD_LIMIT}`,
    "--max-connection-per-server=8",
    "--split=8",
    "--min-split-size=4M",
    "--file-allocation=none",
    "--auto-file-renaming=false",
    "--allow-overwrite=false",
    `--listen-port=${BT_PORT}`,
    `--dht-listen-port=${BT_PORT}`,
    "--enable-dht=true",
    "--bt-enable-lpd=true",
    "--enable-peer-exchange=true",
    "--follow-torrent=true",
    "--bt-save-metadata=false",
    `--seed-time=${SEED_TIME_MIN}`,
    `--dht-file-path=${path.join(DATA_DIR, "dht.dat")}`,
    "--console-log-level=warn",
    "--summary-interval=0",
  ];
  aria2Proc = spawn("aria2c", args, { stdio: ["ignore", "inherit", "inherit"] });
  aria2Proc.on("exit", (code) => {
    log(`aria2 saiu (código ${code}); reiniciando em 5s`);
    aria2Proc = null;
    if (!shuttingDown) setTimeout(startAria2, 5000);
  });
}

let rpcId = 0;
async function aria2(method, ...params) {
  const res = await fetch(`http://127.0.0.1:${ARIA2_PORT}/jsonrpc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: String(++rpcId),
      method: "aria2." + method,
      params: [`token:${ARIA2_SECRET}`, ...params],
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = await res.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
}

async function waitForAria2() {
  for (let i = 0; i < 50; i++) {
    try {
      await aria2("getVersion");
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("aria2 não respondeu");
}

// nomes amigáveis por gid
let names = {};

/** Converte links de hosters simples em link direto quando possível. */
function resolveUri(uri) {
  const u = uri.trim();
  const pd = u.match(/^https?:\/\/pixeldrain\.com\/u\/([A-Za-z0-9]+)/i);
  if (pd) return `https://pixeldrain.com/api/file/${pd[1]}?download`;
  return u;
}

function uriKind(uri) {
  if (/^magnet:/i.test(uri)) return "magnet";
  if (/\.torrent(\?|$)/i.test(uri)) return "torrent";
  if (/^https?:\/\//i.test(uri)) return "http";
  return "outro";
}

async function addDownload(uri, title) {
  if (uriKind(uri) === "outro") throw new Error("Tipo de link não suportado");
  const folder = sanitizeFolder(title);
  const dir = path.join(GAMES_DIR, folder);
  await fsp.mkdir(dir, { recursive: true });
  const gid = await aria2("addUri", [resolveUri(uri)], { dir });
  names[gid] = { title: title || folder, folder, uri, addedAt: Date.now() };
  await writeJson(NAMES_FILE, names);
  return gid;
}

const KEYS = [
  "gid", "status", "totalLength", "completedLength", "downloadSpeed",
  "uploadSpeed", "numSeeders", "connections", "errorMessage", "dir",
  "followedBy", "following", "bittorrent", "files", "infoHash",
];

function summarize(t) {
  const meta = names[t.gid] || (t.following && names[t.following]) || null;
  if (!names[t.gid] && meta) names[t.gid] = meta; // herda o nome do magnet
  const btName = t.bittorrent?.info?.name;
  const firstFile = t.files?.[0]?.path ? path.basename(t.files[0].path) : null;
  const total = Number(t.totalLength);
  const done = Number(t.completedLength);
  return {
    gid: t.gid,
    title: meta?.title || btName || firstFile || t.gid,
    status: t.status, // active | waiting | paused | error | complete | removed
    total,
    done,
    progress: total > 0 ? done / total : 0,
    speed: Number(t.downloadSpeed),
    upSpeed: Number(t.uploadSpeed),
    seeders: t.numSeeders ? Number(t.numSeeders) : null,
    connections: Number(t.connections || 0),
    error: t.errorMessage || null,
    isMetadata: !!t.infoHash && !btName && t.files?.[0]?.path?.startsWith("[METADATA]"),
    isTorrent: !!t.bittorrent,
  };
}

async function listDownloads() {
  const [active, waiting, stopped] = await Promise.all([
    aria2("tellActive", KEYS),
    aria2("tellWaiting", 0, 200, KEYS),
    aria2("tellStopped", 0, 200, KEYS),
  ]);
  const all = [...active, ...waiting, ...stopped];
  // magnet: a entrada de metadados é substituída pela do torrent real
  const hidden = new Set(all.filter((t) => t.followedBy?.length).map((t) => t.gid));
  const list = all.filter((t) => !hidden.has(t.gid)).map(summarize);
  return list.filter((d) => !(d.isMetadata && d.status === "complete"));
}

async function removeDownload(gid) {
  // remove também os filhos (torrent real após magnet)
  const st = await aria2("tellStatus", gid, ["status", "followedBy"]).catch(() => null);
  const gids = [gid, ...(st?.followedBy || [])];
  for (const g of gids) {
    await aria2("forceRemove", g).catch(() => {});
    await new Promise((r) => setTimeout(r, 300));
    await aria2("removeDownloadResult", g).catch(() => {});
    delete names[g];
  }
  await writeJson(NAMES_FILE, names);
}

// ---------------------------------------------------------------- library

const sizeCache = new Map(); // path -> { mtime, size }

async function dirSize(p) {
  let total = 0;
  let entries;
  try {
    entries = await fsp.readdir(p, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const full = path.join(p, e.name);
    if (e.isDirectory()) total += await dirSize(full);
    else if (e.isFile()) total += (await fsp.stat(full).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

async function listLibrary() {
  const entries = await fsp.readdir(GAMES_DIR, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(GAMES_DIR, e.name);
    const st = await fsp.stat(full).catch(() => null);
    if (!st) continue;
    let size = st.size;
    if (e.isDirectory()) {
      const c = sizeCache.get(full);
      if (c && c.mtime === st.mtimeMs) size = c.size;
      else {
        size = await dirSize(full);
        sizeCache.set(full, { mtime: st.mtimeMs, size });
      }
    }
    out.push({ name: e.name, size, modified: st.mtime, isDir: e.isDirectory(), game: cleanTitle(e.name) });
  }
  out.sort((a, b) => b.modified - a.modified);
  return out;
}

async function diskInfo() {
  try {
    const s = await fsp.statfs(GAMES_DIR);
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- http

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function send(res, status, data) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

/** Lê o corpo bruto do pedido como Buffer, com limite de tamanho. */
async function readRaw(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("Arquivo muito grande");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readBody(req) {
  const raw = (await readRaw(req, 1e6)).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

const routes = [
  ["GET", /^\/api\/status$/, async () => ({
    disk: await diskInfo(),
    sources: sources.length,
    items: index.length,
    gamesDir: GAMES_SUBDIR ? `Downloads/${GAMES_SUBDIR}` : "Downloads",
  })],
  ["GET", /^\/api\/sources$/, async () => sources],
  ["POST", /^\/api\/sources$/, async (req) => addSource(String((await readBody(req)).url || "").trim())],
  ["POST", /^\/api\/sources\/import$/, async (req, _m, url) => {
    const name = String(url.searchParams.get("name") || "fonte.json");
    const raw = await readRaw(req, 200 * 1024 * 1024);
    return importSource(name, raw.toString("utf8"));
  }],
  ["POST", /^\/api\/sources\/refresh$/, async () => { await refreshSources(); return sources; }],
  ["DELETE", /^\/api\/sources\/([a-f0-9]+)$/, async (_r, m) => { await removeSource(m[1]); return { ok: true }; }],
  ["GET", /^\/api\/search$/, async (_r, _m, url) => search(url.searchParams.get("q") || "")],
  ["GET", /^\/api\/recent$/, async () => recent()],
  ["GET", /^\/api\/meta$/, async (_r, _m, url) => publicMeta(await resolveMeta(url.searchParams.get("t") || ""))],
  ["GET", /^\/api\/game$/, async (_r, _m, url) => {
    const key = url.searchParams.get("key") || "";
    const options = gameOptions(key);
    const title = url.searchParams.get("t") || options[0]?.title || key;
    const m = publicMeta(await resolveMeta(title));
    const details = m.appid ? await getDetails(m.appid) : null;
    return { key, title: details?.name || m.name || cleanTitle(title), meta: m, details, options };
  }],
  ["GET", /^\/api\/downloads$/, async () => listDownloads()],
  ["POST", /^\/api\/downloads$/, async (req) => {
    const { uri, title } = await readBody(req);
    return { gid: await addDownload(String(uri || ""), String(title || "")) };
  }],
  ["POST", /^\/api\/downloads\/([a-f0-9]+)\/pause$/, async (_r, m) => aria2("pause", m[1])],
  ["POST", /^\/api\/downloads\/([a-f0-9]+)\/resume$/, async (_r, m) => aria2("unpause", m[1])],
  ["POST", /^\/api\/downloads\/([a-f0-9]+)\/retry$/, async (_r, m) => {
    const meta = names[m[1]];
    if (!meta?.uri) throw new Error("Não sei o link original deste download");
    await removeDownload(m[1]);
    return { gid: await addDownload(meta.uri, meta.title) };
  }],
  ["DELETE", /^\/api\/downloads\/([a-f0-9]+)$/, async (_r, m) => { await removeDownload(m[1]); return { ok: true }; }],
  ["GET", /^\/api\/library$/, async () => listLibrary()],
  ["DELETE", /^\/api\/library\/(.+)$/, async (_r, m) => {
    const target = path.join(GAMES_DIR, decodeURIComponent(m[1]));
    if (!isInside(GAMES_DIR, target)) throw new Error("Caminho inválido");
    await fsp.rm(target, { recursive: true, force: true });
    return { ok: true };
  }],
];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (url.pathname.startsWith("/api/")) {
      for (const [method, re, fn] of routes) {
        const m = url.pathname.match(re);
        if (m && req.method === method) return send(res, 200, (await fn(req, m, url)) ?? { ok: true });
      }
      return send(res, 404, { error: "Rota não encontrada" });
    }
    const cm = url.pathname.match(/^\/covers\/(\d+)\/(cover|hero|header)$/);
    if (cm) {
      const f = await getCover(Number(cm[1]), cm[2]);
      if (!f) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "public, max-age=2592000" });
      return fs.createReadStream(f).pipe(res);
    }
    const file = path.join(__dirname, "public", url.pathname === "/" ? "index.html" : url.pathname);
    if (!isInside(path.join(__dirname, "public"), file)) return send(res, 403, { error: "proibido" });
    const data = await fsp.readFile(file).catch(() => null);
    if (!data) return send(res, 404, { error: "não encontrado" });
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  } catch (e) {
    send(res, 400, { error: String(e.message || e) });
  }
});

// ---------------------------------------------------------------- boot

let shuttingDown = false;
async function shutdown() {
  shuttingDown = true;
  log("encerrando…");
  try { await aria2("saveSession"); } catch {}
  aria2Proc?.kill("SIGTERM");
  server.close();
  setTimeout(() => process.exit(0), 1500);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await fsp.mkdir(SOURCES_DIR, { recursive: true });
await fsp.mkdir(GAMES_DIR, { recursive: true });
await fsp.mkdir(COVERS_DIR, { recursive: true });
await fsp.mkdir(DETAILS_DIR, { recursive: true });
meta = await readJson(META_FILE, {});
names = await readJson(NAMES_FILE, {});
await loadSources();
startAria2();
await waitForAria2();
setInterval(refreshSources, REFRESH_HOURS * 3600_000).unref();
server.listen(PORT, () => log(`Hangar em http://0.0.0.0:${PORT} — salvando em ${GAMES_DIR}`));
