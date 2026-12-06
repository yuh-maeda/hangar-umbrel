// Hangar — downloader de jogos headless para umbrelOS
// Lê fontes de download (formato JSON compatível com o Hydra Launcher), permite buscar,
// e baixa via aria2 (torrent/magnet/HTTP) direto para uma pasta da rede.

import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import vm from "node:vm";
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
// pasta da biblioteca -> { title, appid }: a capa vem do jogo escolhido, não do nome do arquivo
const LIBRARY_FILE = path.join(DATA_DIR, "library.json");
const SESSION_FILE = path.join(DATA_DIR, "aria2.session");
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
const TRACKERS_FILE = path.join(DATA_DIR, "trackers.txt");
const TRACKERS_URL =
  process.env.TRACKERS_URL || "https://cdn.jsdelivr.net/gh/ngosang/trackerslist@master/trackers_best.txt";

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
// Inspirado no formatName do Hydra (src/shared/index.ts), com regras extras para
// títulos de fontes: o Hydra faz essa associação no servidor dele.
function cleanTitle(raw) {
  let s = String(raw || "")
    .replace(/ /g, " ")
    // sufixo de site: Jogo-SteamRIP.com, Jogo [www.site.org]
    .replace(/[\s\-[(](?:www\.)?[a-z][a-z0-9]*\.(?:com|net|org|io|cc|to|ru|info|xyz|me|gg)\b\]?/gi, " ")
    .trim();
  // nomes estilo scene/arquivo: Jogo.Nome.v1.2-GRUPO, jogo_nome_edition_4.04a_update_2
  if (!/\s/.test(s) && /[._]/.test(s)) {
    s = s.replace(/(-[A-Za-z0-9]+)+$/, "")
      .replace(/[._]v?\d+\.\d.*$/i, "") // tudo depois da versão é lixo
      .replace(/[._]v\d[\w.]*/gi, " ")
      .replace(/[._]/g, " ");
  }
  s = s
    .replace(/[®™©]/g, "")
    .replace(/\bfree download\b/gi, " ")
    .replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, " ")
    // "Jogo / Outro nome | RePack": fica só o primeiro nome
    .split(/\s+[/|]\s+/)[0]
    .split(/\s+\+\s+|\s+[–—]\s+|\s+-\s+(?=v?\d|build|update|repack|multi)/i)[0]
    .replace(/\b(v|ver\.?|version)\s?\d[\w.\-]*/gi, " ")
    .replace(/\bbuild\s?\d+\b/gi, " ")
    .replace(/\b(repack|multi\d*|x64|x86|goty|dlcs?|update\s?\d*|portable|ost|fitgirl|dodi|elamigos|kaoskrew|steamrip|codex|plaza|skidrow|tenoke|rune|empress|flt|razor1911)\b/gi, " ")
    .replace(/\b(?:(?:deluxe|ultimate|complete|definitive|gold|premium|game of the year|digital|enhanced|anniversary|collector'?s|special|standard|super|legendary)\s+)+edition\b/gi, " ")
    .replace(/\bdirector[’']?s cut\b|\bfriend[’']?s pass\b|\bedition\b/gi, " ")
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
  for (let tentativa = 0; ; tentativa++) {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(15_000),
      headers: { "user-agent": BROWSER_HEADERS["user-agent"], "accept-language": "pt-BR,pt;q=0.9,en;q=0.8" },
    });
    // limite de pedidos da Steam: espera um pouco e tenta de novo
    if (res.status === 429 && tentativa < 2) { await sleep(5000 * (tentativa + 1)); continue; }
    if (!res.ok) throw new Error(`Steam HTTP ${res.status}`);
    return res.json();
  }
}

/** Termos de busca do mais completo ao mais curto (sem subtítulo, sem "Remake" etc.). */
function searchTerms(title) {
  const t = cleanTitle(title);
  const semSub = t.split(/\s*[:–—]\s+|\s+-\s+/)[0];
  const semExtra = (x) => x.replace(/\b(remake|remastered|remaster|bundle|collection|trilogy|hd)\b/gi, " ").replace(/\s+/g, " ").trim();
  return [...new Set([t, semExtra(t), semSub, semExtra(semSub)])].filter((x) => normalize(x).length >= 2);
}

function similarity(a, b) {
  a = normalize(a); b = normalize(b);
  if (a === b) return 1;
  const ta = new Set(a.split(" ")), tb = b.split(" ");
  const inter = tb.filter((x) => ta.has(x)).length;
  return inter / Math.max(ta.size, tb.length);
}

// itens da loja que não são o jogo em si (DLC, trilha sonora...)
const EXTRA_RE = /\b(soundtrack|ost|artbook|art book|dlc|season pass|unlock|demo|playtest|pack|upgrade|costume|expansion|dedicated server|sdk|editor|wallpapers?|bonus content)\b/i;

/** Semelhança entre o título da fonte e um item da Steam (os dois limpos do mesmo jeito). */
function matchScore(term, steamName) {
  let sc = similarity(cleanTitle(term), cleanTitle(steamName));
  if (EXTRA_RE.test(steamName) && !EXTRA_RE.test(term)) sc *= 0.5;
  return sc;
}

// v3: limpeza de nomes nova; refaz também os acertos antigos, que podiam ser DLC
const META_V = 3;
const inflight = new Map();
async function resolveMeta(title) {
  const key = gameKey(title);
  if (!key) return { key, appid: null };
  const cached = meta[key];
  if (cached?.v === META_V && (cached.appid || Date.now() - cached.at < 7 * DAY)) return { key, ...cached };
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    let best = null, bestScore = 0;
    for (const [i, term] of searchTerms(title).entries()) {
      // cc=US: a loja do Brasil esconde jogos que não são vendidos aqui
      const data = await steamQueue(() => steamJson(
        `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&l=brazilian&cc=US`
      ));
      for (const it of data.items || []) {
        if (it.type && it.type !== "app") continue;
        const sc = matchScore(term, it.name);
        if (sc > bestScore) { best = it; bestScore = sc; }
      }
      // termos encurtados precisam de uma semelhança maior
      if (bestScore >= (i === 0 ? 0.5 : 0.6)) break;
      best = null; bestScore = 0;
    }
    const entry = best
      ? {
          appid: best.id,
          name: best.name,
          assetBase: String(best.tiny_image || "").replace(/[^/]*$/, ""),
          at: Date.now(),
          v: META_V,
        }
      : { appid: null, at: Date.now(), v: META_V };
    meta[key] = entry;
    metaDirty = true;
    return { key, ...entry };
  })()
    // erro de rede/limite: não guarda nada, a interface tenta de novo depois
    .catch((e) => { log("steam:", e.message); return { key, appid: null, retry: true }; })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

function publicMeta(m) {
  if (!m?.appid) return { key: m?.key, appid: null, retry: !!m?.retry };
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
    let falhaRede = false;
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
      } catch { falhaRede = true; /* tenta o próximo */ }
    }
    // só lembra que não existe quando a Steam respondeu de fato
    if (!falhaRede) await fsp.writeFile(miss, "");
    return null;
  })().finally(() => coverInflight.delete(id));
  coverInflight.set(id, p);
  return p;
}

// ---------------------------------------------------------------- configurações

/** { onefichierKey } — guardado no volume de dados */
let settings = {};
async function saveSettings(body) {
  if (typeof body.onefichierKey === "string") settings.onefichierKey = body.onefichierKey.trim() || undefined;
  await writeJson(SETTINGS_FILE, settings);
  return publicSettings();
}
const publicSettings = () => ({ onefichier: !!settings.onefichierKey });

// ---------------------------------------------------------------- rastreadores (torrent)

// lista reserva, usada até a lista atualizada ser baixada
let trackers = [
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.demonii.com:1337/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://exodus.desync.com:6969/announce",
  "udp://explodie.org:6969/announce",
  "udp://tracker.dler.org:6969/announce",
  "udp://tracker.tiny-vps.com:6969/announce",
  "http://tracker.opentrackr.org:1337/announce",
];

const parseTrackers = (text) =>
  [...new Set(String(text).split(/\s+/).filter((t) => /^(udp|https?|wss?):\/\/[^\s,]+$/i.test(t)))].slice(0, 120);

async function loadTrackers() {
  const saved = parseTrackers(await fsp.readFile(TRACKERS_FILE, "utf8").catch(() => ""));
  if (saved.length) trackers = saved;
}

/** Baixa a lista pública de rastreadores e aplica nos próximos downloads. */
async function updateTrackers() {
  try {
    const res = await fetch(TRACKERS_URL, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = parseTrackers(await res.text());
    if (list.length < 5) throw new Error("lista vazia");
    trackers = list;
    await fsp.writeFile(TRACKERS_FILE, list.join("\n"));
    await aria2("changeGlobalOption", { "bt-tracker": list.join(",") });
    log(`rastreadores: ${list.length} atualizados`);
  } catch (e) {
    log("rastreadores:", e.message);
  }
}

// ---------------------------------------------------------------- sites de arquivos
// Converte o link da página (Gofile, Mediafire, Pixeldrain...) no link do arquivo.
// Baseado nos resolvedores do Hydra Launcher (github.com/hydralauncher/hydra).

const UA = BROWSER_HEADERS["user-agent"];
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };
const isHost = (u, domains) => { const h = hostOf(u); return domains.some((d) => h === d || h.endsWith("." + d)); };
const timeout = (ms = 20_000) => AbortSignal.timeout(ms);

// --- Pixeldrain
async function resolvePixeldrain(uri) {
  const id = new URL(uri).pathname.match(/^\/(?:u|api\/file)\/([A-Za-z0-9]+)/)?.[1];
  if (!id) throw new Error("Link do Pixeldrain não reconhecido (pastas /l/ não são suportadas)");
  const res = await fetch(`https://pixeldrain.com/api/file/${id}/info`, { headers: { "user-agent": UA }, signal: timeout() });
  if (res.status === 404) throw new Error("Arquivo não encontrado no Pixeldrain (apagado ou expirado)");
  const info = await res.json().catch(() => ({}));
  if (!res.ok || info.availability || info.can_download === false) {
    throw new Error("O Pixeldrain não liberou este arquivo agora (limite diário ou arquivo indisponível). Tente mais tarde.");
  }
  return { url: `https://pixeldrain.com/api/file/${id}?download` };
}

// --- Mediafire
async function resolveMediafire(uri, depth = 0) {
  if (/^https?:\/\/download\d+\.mediafire\.com\//i.test(uri)) return { url: uri };
  const res = await fetch(uri.replace(/^http:/i, "https:"), { headers: { "user-agent": UA }, signal: timeout(30_000) });
  if (res.status === 404) throw new Error("Arquivo não encontrado no Mediafire");
  if (!res.ok) throw new Error(`O Mediafire respondeu HTTP ${res.status}`);
  const html = await res.text();
  const direct = html.match(/["'](https?:\/\/download\d+\.mediafire\.com\/[^"']+)["']/);
  if (direct) return { url: direct[1] };
  const pre = html.match(/["']((?:https?:)?\/\/(?:www\.)?mediafire\.com\/(?:file|view|download)\/[^"'?]+\?dkey=[^"']+)["']/);
  if (pre && depth < 1) return resolveMediafire(pre[1].startsWith("//") ? "https:" + pre[1] : pre[1], depth + 1);
  throw new Error("Não achei o arquivo na página do Mediafire (pode ter sido removido)");
}

// --- Gofile (conta de visitante + "website token", como o site faz no navegador)
const gofile = { token: null, secret: null, lang: "en-US", file: path.join(DATA_DIR, "gofile-token.json") };

function gofileHeaders(token) {
  const h = { "user-agent": UA, accept: "application/json", origin: "https://gofile.io", referer: "https://gofile.io/" };
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

/** Roda o script do Gofile isolado e descobre o segredo usado no X-Website-Token. */
function extractGofileSecret(script) {
  let captured;
  const nav = { userAgent: "HangarUA", language: "HangarLang" };
  const ctx = vm.createContext({
    appdata: {}, crypto: crypto.webcrypto, Date, Math, URLSearchParams, navigator: nav,
    console: { log() {}, warn() {}, error() {} },
    window: { crypto: crypto.webcrypto, location: { hostname: "gofile.io", search: "" }, navigator: nav },
  });
  vm.runInContext(script, ctx, { timeout: 1000 });
  if (typeof ctx.generateWT !== "function") throw new Error("gerador do token não encontrado");
  ctx._sha256 = (x) => { captured = String(x); return "0".repeat(64); };
  vm.runInContext('generateWT("HangarToken")', ctx, { timeout: 1000 });
  const prefix = "HangarUA::HangarLang::HangarToken::";
  if (!captured?.startsWith(prefix)) throw new Error("o formato do token do Gofile mudou");
  const secret = captured.slice(prefix.length).split("::").slice(1).join("::").trim();
  if (!secret) throw new Error("segredo do Gofile vazio");
  return secret;
}

async function gofileSecret() {
  if (gofile.secret) return gofile.secret;
  const urls = ["https://gofile.io/dist/js/wt.obf.js", "https://gofile.io/js/wt.obf.js"];
  try {
    const html = await (await fetch("https://gofile.io/", { headers: { "user-agent": UA, accept: "text/html" }, signal: timeout() })).text();
    const m = html.match(/<script[^>]+src=["']([^"']*wt[^"'/]*\.js)["']/i);
    if (m) {
      const u = new URL(m[1], "https://gofile.io/");
      // só aceita scripts do próprio Gofile
      if (u.protocol === "https:" && (u.hostname === "gofile.io" || u.hostname.endsWith(".gofile.io"))) urls.unshift(u.href);
    }
  } catch { /* usa os endereços conhecidos */ }
  let last;
  for (const u of new Set(urls)) {
    try {
      const res = await fetch(u, { headers: { "user-agent": UA, referer: "https://gofile.io/" }, signal: timeout() });
      const js = await res.text();
      if (!res.ok || js.trimStart().startsWith("<")) throw new Error(`HTTP ${res.status}`);
      return (gofile.secret = extractGofileSecret(js));
    } catch (e) { last = e; }
  }
  throw new Error(`Não consegui preparar o acesso ao Gofile (${last?.message})`);
}

async function gofileWT(token) {
  const slot = Math.floor(Date.now() / 1000 / 14400);
  const raw = `${UA}::${gofile.lang}::${token}::${slot}::${await gofileSecret()}`;
  return crypto.createHash("sha256").update(raw).digest("hex");
}

async function gofileToken(force = false) {
  if (!force && gofile.token) return gofile.token;
  if (!force) {
    const saved = await readJson(gofile.file, null);
    if (saved?.token) return (gofile.token = saved.token);
  }
  const res = await fetch("https://api.gofile.io/accounts", {
    method: "POST",
    headers: { ...gofileHeaders(), "x-website-token": await gofileWT(""), "x-bl": gofile.lang },
    signal: timeout(),
  });
  const body = await res.json().catch(() => null);
  if (body?.status === "error-rateLimit" || res.status === 429) throw new Error("O Gofile limitou os pedidos. Tente de novo em alguns minutos.");
  if (body?.status !== "ok" || !body.data?.token) throw new Error(`O Gofile não criou a conta de visitante (${body?.status || "HTTP " + res.status})`);
  gofile.token = body.data.token;
  await writeJson(gofile.file, { token: gofile.token, at: Date.now() });
  return gofile.token;
}

const GOFILE_ERRORS = {
  "error-notFound": "Arquivo não encontrado no Gofile (apagado ou expirado)",
  "error-passwordRequired": "Esse arquivo do Gofile tem senha",
  "error-notPremium": "O Gofile só libera esse conteúdo para contas premium",
  "error-rateLimit": "O Gofile limitou os pedidos. Tente de novo em alguns minutos.",
};
class GofileTokenError extends Error {}

async function gofileFind(id, token, seen = new Set()) {
  if (seen.has(id) || seen.size > 20) return null;
  seen.add(id);
  const qs = new URLSearchParams({ page: "1", pageSize: "1000", sortField: "createTime", sortDirection: "-1" });
  const res = await fetch(`https://api.gofile.io/contents/${encodeURIComponent(id)}?${qs}`, {
    headers: { ...gofileHeaders(token), "x-website-token": await gofileWT(token), "x-bl": gofile.lang },
    signal: timeout(),
  });
  const body = await res.json().catch(() => null);
  const status = body?.status || (res.status === 429 ? "error-rateLimit" : `HTTP ${res.status}`);
  if (/wrongToken|notAuthenticated|badToken/i.test(status) || res.status === 401) throw new GofileTokenError(status);
  if (status !== "ok" || !body.data) throw new Error(GOFILE_ERRORS[status] || `O Gofile respondeu ${status}`);
  const data = body.data;
  if (data.canAccess === false) throw new Error(data.password ? GOFILE_ERRORS["error-passwordRequired"] : "Esse conteúdo do Gofile é privado ou expirou");
  if (data.type === "file") return data.link || null;
  const children = Object.values(data.children || {});
  const file = children.find((c) => c.type === "file" && c.link);
  if (file) return file.link;
  for (const c of children) {
    if (c.type === "folder" && c.canAccess !== false) {
      const link = await gofileFind(c.id, token, seen);
      if (link) return link;
    }
  }
  return null;
}

async function resolveGofile(uri) {
  const id = new URL(uri).pathname.match(/^\/d\/([A-Za-z0-9-]+)/)?.[1];
  if (!id) throw new Error("Link do Gofile não reconhecido (esperado gofile.io/d/…)");
  let token = await gofileToken();
  let link;
  try {
    link = await gofileFind(id, token);
  } catch (e) {
    if (!(e instanceof GofileTokenError)) throw e;
    token = await gofileToken(true); // conta de visitante expirou: cria outra
    link = await gofileFind(id, token);
  }
  if (!link) throw new Error("Nenhum arquivo encontrado nessa pasta do Gofile");
  return { url: link, headers: [`Cookie: accountToken=${token}`] };
}

// --- 1fichier (somente com chave de API de conta premium; a API oficial gera o link)
const ONEFICHIER_DOMAINS = ["1fichier.com", "alterupload.com", "cjoint.net", "desfichiers.com", "dfichiers.com",
  "megadl.fr", "mesfichiers.org", "piecejointe.net", "pjointe.com", "tenvoi.com", "dl4free.com"];

async function resolve1fichier(uri) {
  if (!settings.onefichierKey) {
    throw new Error("O 1fichier só permite download automático com conta premium. Coloque sua chave de API em Fontes → Contas, ou baixe pelo navegador.");
  }
  const res = await fetch("https://api.1fichier.com/v1/download/get_token.cgi", {
    method: "POST",
    headers: { authorization: `Bearer ${settings.onefichierKey}`, "content-type": "application/json" },
    body: JSON.stringify({ url: uri }),
    signal: timeout(),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.status !== "OK" || !body.url) throw new Error(`O 1fichier recusou: ${body.message || "HTTP " + res.status}`);
  return { url: body.url };
}

// --- Rootz
async function resolveRootz(uri) {
  const id = new URL(uri).pathname.match(/^\/d\/([^/]+)/)?.[1];
  if (!id) throw new Error("Link do Rootz não reconhecido (esperado rootz.so/d/…)");
  const base = "https://www.rootz.so";
  const page = await fetch(`${base}/d/${id}`, { headers: { "user-agent": UA, accept: "text/html" }, signal: timeout() });
  if (page.status === 404) throw new Error("Arquivo não encontrado no Rootz");
  const token = (await page.text()).match(/\\?"pageToken\\?"\s*:\s*\\?"([^"\\]+)/)?.[1];
  if (!token) throw new Error("Não consegui ler a página do Rootz");
  const res = await fetch(`${base}/api/files/download-by-short?shortId=${encodeURIComponent(id)}`, {
    headers: { "user-agent": UA, accept: "application/json", referer: `${base}/d/${id}`, "x-page-token": token },
    signal: timeout(),
  });
  const body = await res.json().catch(() => ({}));
  const d = body.data;
  if (!body.success || !d?.fileId) throw new Error(`Rootz: ${body.error || "HTTP " + res.status}`);
  if (d.status && d.status !== "active") throw new Error(`Rootz: arquivo ${d.status}`);
  if (d.downloadAllowed === false) throw new Error("Rootz: download não permitido");
  if (d.passwordProtected) throw new Error("Rootz: arquivo com senha");
  return { url: `${base}/api/files/proxy-download/${d.fileId}` };
}

// --- FileKeeper (XFileSharing: espera a contagem da página e envia o formulário)
async function resolveFileKeeper(uri) {
  const origin = "https://filekeeper.net";
  if (new URL(uri).origin !== origin) throw new Error("Link do FileKeeper não reconhecido");
  const cookies = new Map();
  const request = async (url, init = {}) => {
    for (let i = 0; i <= 5; i++) {
      const res = await fetch(url, {
        ...init, redirect: "manual", signal: timeout(30_000),
        headers: { ...init.headers, "user-agent": UA, cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") },
      });
      for (const c of res.headers.getSetCookie()) {
        const pair = c.split(";")[0], eq = pair.indexOf("=");
        if (eq > 0) cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
      }
      const loc = res.headers.get("location");
      if (!loc) return { res, url, left: false };
      await res.body?.cancel();
      url = new URL(loc, url).href;
      if (new URL(url).origin !== origin) return { res, url, left: true };
      init = {};
    }
    throw new Error("O FileKeeper redirecionou vezes demais");
  };
  const page = await request(uri);
  if (page.res.status === 404) throw new Error("Arquivo não encontrado no FileKeeper");
  if (!page.res.ok || page.left) throw new Error(`O FileKeeper respondeu HTTP ${page.res.status}`);
  const html = await page.res.text();
  const read = (n) => new RegExp(`data-${n}="([^"]*)"`).exec(html)?.[1];
  const code = read("code");
  if (!code) throw new Error("Não achei o formulário de download do FileKeeper");
  if (read("has-password") === "true") throw new Error("Esse arquivo do FileKeeper tem senha");
  if (read("has-captcha") === "true") throw new Error("O FileKeeper pediu captcha para este arquivo; baixe pelo navegador");
  await sleep(Math.min(Number(read("countdown")) || 0, 30) * 1000);
  const out = await request(page.url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", referer: page.url },
    body: new URLSearchParams({ op: "download2", id: code, rand: read("rand") ?? "", referer: read("referer") ?? "",
      method_free: read("method") || "Free download", down_direct: "1" }),
  });
  if (!out.left) throw new Error("O FileKeeper não devolveu o link do arquivo");
  return { url: out.url };
}

const HOSTERS = [
  { name: "Gofile", domains: ["gofile.io"], resolve: resolveGofile },
  { name: "Pixeldrain", domains: ["pixeldrain.com", "pixeldra.in"], resolve: resolvePixeldrain },
  { name: "Mediafire", domains: ["mediafire.com"], resolve: resolveMediafire },
  { name: "1fichier", domains: ONEFICHIER_DOMAINS, resolve: resolve1fichier },
  { name: "Rootz", domains: ["rootz.so"], resolve: resolveRootz },
  { name: "FileKeeper", domains: ["filekeeper.net"], resolve: resolveFileKeeper },
];
// sites conhecidos que não dá para baixar direto do servidor
const UNSUPPORTED = [
  { domains: ["mega.nz", "mega.io"], msg: "O MEGA não é suportado: os arquivos são criptografados e só o site deles abre." },
  { domains: ["drive.google.com"], msg: "O Google Drive não é suportado ainda; baixe pelo navegador." },
];

/** Resolve um link http(s) e confere se ele entrega um arquivo, e não uma página. */
async function resolveHttp(uri) {
  const bad = UNSUPPORTED.find((u) => isHost(uri, u.domains));
  if (bad) throw new Error(bad.msg);
  const hoster = HOSTERS.find((h) => isHost(uri, h.domains));
  let target = { url: uri, headers: [] };
  if (hoster) {
    try {
      target = { headers: [], ...(await hoster.resolve(uri)) };
    } catch (e) {
      log(`${hoster.name}: ${e.message}`);
      const msg = String(e.message || e);
      throw new Error(msg.toLowerCase().includes(hoster.name.toLowerCase()) ? msg : `${hoster.name}: ${msg}`);
    }
  }
  if (uriKind(target.url) === "torrent") return target;
  // testa o primeiro byte: se vier HTML, o aria2 só baixaria a página
  const extra = Object.fromEntries(target.headers.map((h) => [h.slice(0, h.indexOf(":")).trim(), h.slice(h.indexOf(":") + 1).trim()]));
  try {
    const res = await fetch(target.url, { headers: { "user-agent": UA, range: "bytes=0-0", ...extra }, signal: timeout() });
    res.body?.cancel().catch(() => {});
    const type = (res.headers.get("content-type") || "").toLowerCase();
    if (res.status === 404 || res.status === 410) throw new Error(`Arquivo não encontrado (HTTP ${res.status})`);
    if (type.includes("text/html")) {
      throw new Error(hoster
        ? `${hoster.name} devolveu uma página em vez do arquivo. Tente de novo mais tarde.`
        : `Esse link abre uma página do site ${hostOf(uri)}, não o arquivo. Esse site ainda não é suportado pelo Hangar.`);
    }
  } catch (e) {
    if (e.name !== "TimeoutError" && !/fetch failed/i.test(e.message)) throw e;
    // falha de rede no teste: deixa o aria2 tentar mesmo assim
  }
  return target;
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
    // torrent: rastreadores públicos e ponto de entrada do DHT, senão magnets
    // sem rastreador nunca acham pares na primeira execução
    `--bt-tracker=${trackers.join(",")}`,
    "--dht-entry-point=dht.transmissionbt.com:6881",
    "--bt-max-peers=100",
    "--bt-request-peer-speed-limit=5M",
    "--bt-tracker-connect-timeout=15",
    "--bt-tracker-timeout=15",
    // o DNS assíncrono do aria2 falha com frequência dentro do Docker
    "--async-dns=false",
    "--disable-ipv6=true",
    // http: sites de arquivos recusam clientes que não parecem navegador
    `--user-agent=${BROWSER_HEADERS["user-agent"]}`,
    "--content-disposition-default-utf8=true",
    "--max-tries=5",
    "--retry-wait=10",
  ];
  if (fs.existsSync("/etc/ssl/certs/ca-certificates.crt")) args.push("--ca-certificate=/etc/ssl/certs/ca-certificates.crt");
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

function uriKind(uri) {
  if (/^magnet:/i.test(uri)) return "magnet";
  if (/\.torrent(\?|$)/i.test(uri)) return "torrent";
  if (/^https?:\/\//i.test(uri)) return "http";
  return "outro";
}

let library = {};

/** ID da Steam do jogo: o que a tela do jogo mandou ou, sem ele, procura pelo título. */
async function appidFor(title, appid) {
  const n = Number(appid);
  if (Number.isInteger(n) && n > 0) return n;
  if (!title || /^download( manual)?$/i.test(title)) return null; // título padrão, não é nome de jogo
  return (await resolveMeta(title).catch(() => null))?.appid || null;
}

async function addDownload(uri, title, appid) {
  uri = String(uri || "").trim();
  const kind = uriKind(uri);
  if (kind === "outro") throw new Error("Tipo de link não suportado");
  // sites de arquivos: troca o link da página pelo link do arquivo
  const target = kind === "http" ? await resolveHttp(uri) : { url: uri, headers: [] };
  const folder = sanitizeFolder(title);
  const dir = path.join(GAMES_DIR, folder);
  await fsp.mkdir(dir, { recursive: true });
  const opts = { dir };
  if (target.headers?.length) opts.header = target.headers;
  const gid = await aria2("addUri", [target.url], opts);
  appid = await appidFor(title, appid);
  names[gid] = { title: title || folder, folder, uri, appid, addedAt: Date.now() };
  await writeJson(NAMES_FILE, names);
  if (appid || !library[folder]) {
    library[folder] = { title: title || folder, appid };
    await writeJson(LIBRARY_FILE, library);
  }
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
    appid: meta?.appid || null,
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
    const known = library[e.name];
    out.push({ name: e.name, size, modified: st.mtime, isDir: e.isDirectory(), game: cleanTitle(known?.title || e.name), appid: known?.appid || null });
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
  ["GET", /^\/api\/settings$/, async () => publicSettings()],
  ["POST", /^\/api\/settings$/, async (req) => saveSettings(await readBody(req))],
  ["GET", /^\/api\/downloads$/, async () => listDownloads()],
  ["POST", /^\/api\/downloads$/, async (req) => {
    const { uri, title, appid } = await readBody(req);
    return { gid: await addDownload(String(uri || ""), String(title || ""), appid) };
  }],
  ["POST", /^\/api\/downloads\/([a-f0-9]+)\/pause$/, async (_r, m) => aria2("pause", m[1])],
  ["POST", /^\/api\/downloads\/([a-f0-9]+)\/resume$/, async (_r, m) => aria2("unpause", m[1])],
  ["POST", /^\/api\/downloads\/([a-f0-9]+)\/retry$/, async (_r, m) => {
    const meta = names[m[1]];
    if (!meta?.uri) throw new Error("Não sei o link original deste download");
    await removeDownload(m[1]);
    return { gid: await addDownload(meta.uri, meta.title, meta.appid) };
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
library = await readJson(LIBRARY_FILE, {});
settings = await readJson(SETTINGS_FILE, {});
await loadTrackers();
await loadSources();
startAria2();
await waitForAria2();
updateTrackers();
setInterval(updateTrackers, DAY).unref();
setInterval(refreshSources, REFRESH_HOURS * 3600_000).unref();
server.listen(PORT, () => log(`Hangar em http://0.0.0.0:${PORT} — salvando em ${GAMES_DIR}`));
