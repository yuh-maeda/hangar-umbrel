// Extração de arquivos compactados com o 7-Zip.
// Fluxo baseado no do Hydra Launcher (crates/hydra-downloads/src/extraction.rs).

import fsp from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

const SEVENZIP = process.env.SEVENZIP || "7zz";

// cada formato com seus volumes: o grupo 1 é o nome sem a parte
const FORMATS = [
  ["part", /^(.+)\.part\d+\.rar$/i],
  ["7z.001", /^(.+)\.7z\.\d{3}$/i],
  ["zip.001", /^(.+)\.zip\.\d{3}$/i],
  ["rar", /^(.+)\.(?:rar|r\d\d)$/i],
  ["zip", /^(.+)\.(?:zip|z\d\d)$/i],
  ["7z", /^(.+)\.7z$/i],
];
const FIRST_VOLUME = /(?:\.part0*1\.rar|\.(?:7z|zip)\.001|(?<!\.part\d+)\.(?:rar|zip|7z))$/i;

/** { base, key }: arquivos com a mesma key são volumes do mesmo pacote. null = não é compactado. */
export function archiveOf(name) {
  for (const [format, re] of FORMATS) {
    const base = name.match(re)?.[1];
    if (base) return { base, key: `${format}:${base.toLowerCase()}` };
  }
  return null;
}

/** Um arquivo de cada pacote que está direto em `root` (subpastas podem ser dados do jogo). */
export function pickArchives(files, root) {
  const top = files.filter((f) => path.dirname(f) === path.normalize(root));
  // com um executável ao lado, o .zip/.rar é dado do jogo ou do instalador: apagar quebraria
  if (top.some((f) => /\.(exe|msi)$/i.test(f))) return [];
  const sets = new Map();
  for (const f of top) {
    const a = archiveOf(path.basename(f));
    if (a && !sets.has(a.key)) sets.set(a.key, f);
  }
  return [...sets.values()];
}

function run(args, cwd, signal, onText) {
  return new Promise((resolve, reject) => {
    const p = spawn(SEVENZIP, args, { cwd, signal, stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    p.stdout.setEncoding("utf8").on("data", onText);
    p.stderr.setEncoding("utf8").on("data", (t) => { err = (err + t).slice(-4000); });
    p.on("error", reject);
    p.on("close", (code) => {
      if (code === 0) return resolve();
      if (/wrong password|encrypted/i.test(err)) return reject(new Error("o arquivo tem senha"));
      if (/missing volume|unexpected end/i.test(err)) return reject(new Error("falta uma parte do arquivo ou ele está incompleto"));
      reject(new Error(err.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 4).join(" | ") || `7-Zip saiu com código ${code}`));
    });
  });
}

async function unpackedSize(file, signal) {
  let out = "";
  await run(["l", "-slt", "-ba", "-spd", "-p", file], path.dirname(file), signal, (t) => { out += t; });
  return [...out.matchAll(/^Size = (\d+)/gm)].reduce((sum, m) => sum + Number(m[1]), 0);
}

async function freeName(dir, base) {
  for (let i = 1; ; i++) {
    const dest = path.join(dir, i === 1 ? base : `${base} (${i})`);
    if (!(await fsp.lstat(dest).catch(() => null))) return dest;
  }
}

/**
 * Extrai o pacote de `file` numa pasta ao lado e apaga todos os volumes.
 * Os originais só são apagados depois que tudo deu certo.
 * Devolve a pasta criada, ou null se ainda faltam volumes por baixar.
 */
export async function extractArchive(file, { onProgress = () => {}, signal, nested = true } = {}) {
  const dir = path.dirname(file);
  const { base, key } = archiveOf(path.basename(file));
  const all = await fsp.readdir(dir);
  const volumes = all.filter((n) => archiveOf(n)?.key === key);
  const first = volumes.find((n) => FIRST_VOLUME.test(n));
  // .aria2 ao lado = essa parte ainda está baixando
  if (!first || volumes.some((n) => all.includes(n + ".aria2"))) return null;

  const archive = path.join(dir, first);
  const need = await unpackedSize(archive, signal);
  const disk = await fsp.statfs(dir);
  if (need > disk.bavail * disk.bsize) {
    throw new Error(`falta espaço no disco (precisa de ${(need / 1024 ** 3).toFixed(1)} GB livres)`);
  }

  const tmp = path.join(dir, `.extraindo-${base}`);
  await fsp.rm(tmp, { recursive: true, force: true }); // sobra de uma extração interrompida
  await fsp.mkdir(tmp);
  try {
    // -p vazio: com senha, falha em vez de ficar esperando alguém digitar
    await run(["x", archive, "-o.", "-y", "-bsp1", "-spd", "-p"], tmp, signal, (t) => {
      const pct = t.match(/(\d+)%(?!.*\d+%)/s);
      if (pct) onProgress(Number(pct[1]) / 100);
    });
    if (nested) await extractNested(tmp, signal);
    const dest = await freeName(dir, base);
    await fsp.rename(tmp, dest);
    for (const v of volumes) await fsp.rm(path.join(dir, v), { force: true });
    return dest;
  } catch (e) {
    await fsp.rm(tmp, { recursive: true, force: true });
    throw e;
  }
}

/** Pacote dentro de pacote (ex.: .zip com .rar em partes): mais um nível, como o Hydra. */
async function extractNested(root, signal) {
  let entries = await fsp.readdir(root, { withFileTypes: true });
  if (entries.length === 1 && entries[0].isDirectory()) {
    root = path.join(root, entries[0].name);
    entries = await fsp.readdir(root, { withFileTypes: true });
  }
  const files = entries.filter((e) => e.isFile()).map((e) => path.join(root, e.name));
  for (const f of pickArchives(files, root)) {
    try {
      await extractArchive(f, { signal, nested: false });
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log(`pacote interno mantido (${path.basename(f)}): ${e.message}`);
    }
  }
}
