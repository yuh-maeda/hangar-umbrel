// node --test  (precisa do 7-Zip: SEVENZIP="C:/Program Files/7-Zip/7z.exe" no Windows)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { archiveOf, pickArchives, extractArchive } from "../extract.js";
import { cleanPlayed, mainGenre, readClaims } from "../played.js";
import { yearStats, seasonYear } from "../public/stats.js";
import { parseSteamRows, sizeGB, filterItems, sortGames } from "../catalog.js";

const SEVENZIP = process.env.SEVENZIP || "7zz";
const zip = (cwd, ...args) => execFileSync(SEVENZIP, ["a", "-y", ...args], { cwd, stdio: "ignore" });
const ls = (d) => fs.readdirSync(d).sort();

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hangar-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "jogo.bin"), Buffer.alloc(300_000, "x"));
  return dir;
}

test("reconhece volumes do mesmo pacote", () => {
  const same = (a, b) => assert.equal(archiveOf(a).key, archiveOf(b).key, `${a} ${b}`);
  same("Jogo.part1.rar", "Jogo.part02.rar");
  same("Jogo.rar", "Jogo.r00");
  same("Jogo.zip", "Jogo.z01");
  same("Jogo.7z.001", "Jogo.7z.002");
  assert.notEqual(archiveOf("Jogo.zip").key, archiveOf("Jogo.rar").key);
  assert.equal(archiveOf("setup.exe"), null);
});

test("só escolhe pacotes da raiz e poupa downloads com executável", () => {
  const f = (...n) => n.map((x) => path.join("raiz", x));
  assert.deepEqual(pickArchives(f("a.part1.rar", "a.part2.rar", "leia.txt", "dados/b.zip"), "raiz"), f("a.part1.rar"));
  assert.deepEqual(pickArchives(f("jogo.exe", "dados.zip"), "raiz"), []);
});

test("extrai, apaga o original e não sobrescreve pasta existente", async (t) => {
  const dir = sandbox(t);
  zip(dir, "Jogo.zip", "jogo.bin");
  fs.mkdirSync(path.join(dir, "Jogo"));
  const dest = await extractArchive(path.join(dir, "Jogo.zip"));
  assert.equal(path.basename(dest), "Jogo (2)");
  assert.equal(fs.statSync(path.join(dest, "jogo.bin")).size, 300_000);
  assert.deepEqual(ls(dir), ["Jogo", "Jogo (2)", "jogo.bin"]);
});

test("pacote em partes dentro de um zip: extrai os dois e apaga tudo", async (t) => {
  const dir = sandbox(t);
  zip(dir, "-mx0", "-v100k", "dentro.7z", "jogo.bin");
  zip(dir, "fora.zip", "dentro.7z.*");
  for (const f of ls(dir)) if (f !== "fora.zip") fs.rmSync(path.join(dir, f));
  const dest = await extractArchive(path.join(dir, "fora.zip"));
  assert.deepEqual(ls(dir), ["fora"]);
  assert.deepEqual(ls(dest), ["dentro"]);
  assert.deepEqual(ls(path.join(dest, "dentro")), ["jogo.bin"]);
});

test("espera as outras partes terminarem de baixar", async (t) => {
  const dir = sandbox(t);
  zip(dir, "-mx0", "-v100k", "Jogo.7z", "jogo.bin");
  fs.writeFileSync(path.join(dir, "Jogo.7z.002.aria2"), "");
  const before = ls(dir);
  assert.equal(await extractArchive(path.join(dir, "Jogo.7z.001")), null);
  assert.deepEqual(ls(dir), before);
});

test("falhou: mantém o original e limpa a pasta temporária", async (t) => {
  const dir = sandbox(t);
  zip(dir, "-psegredo", "senha.7z", "jogo.bin");
  zip(dir, "-mx0", "-v100k", "falta.7z", "jogo.bin");
  fs.rmSync(path.join(dir, "falta.7z.002"));
  fs.writeFileSync(path.join(dir, "ruim.zip"), "isto não é um zip");
  const before = ls(dir);
  await assert.rejects(extractArchive(path.join(dir, "senha.7z")), /senha/);
  await assert.rejects(extractArchive(path.join(dir, "falta.7z.001")));
  await assert.rejects(extractArchive(path.join(dir, "ruim.zip")));
  assert.deepEqual(ls(dir), before);
});

test("catálogo: lê a Steam, filtra e ordena", () => {
  const row = `<a href="x" data-ds-appid="10" data-ds-tagids="[19,122]"><span class="title">Tom &amp; Jerry</span></a>`;
  assert.deepEqual(parseSteamRows(row), [{ appid: 10, name: "Tom & Jerry", tags: [19, 122] }]);
  assert.equal(sizeGB("12.4 GB"), 12.4);
  assert.equal(sizeGB("512 MB"), 0.5);
  assert.equal(sizeGB("?"), null);
  const items = [
    { sourceId: "a", key: "jogo um", fileSize: "3 GB" },
    { sourceId: "b", key: "jogo dois", fileSize: "30 GB" },
    { sourceId: "b", key: "jogo tres", fileSize: null },
  ];
  assert.equal(filterItems(items, { tokens: ["jogo"] }).length, 3);
  assert.deepEqual(filterItems(items, { source: "b", min: 20, max: 50 }), [items[1]]);
  const games = [{ key: "b", title: "B", latest: "2026" }, { key: "a", title: "A", latest: "2025", rank: 3 }];
  assert.deepEqual(sortGames([...games], "popular").map((g) => g.key), ["a", "b"]);
  assert.deepEqual(sortGames([...games], "recent").map((g) => g.key), ["b", "a"]);
  assert.deepEqual(sortGames([...games], "popular", "b").map((g) => g.key), ["b", "a"]);
});

test("zerados: confere os campos e recusa o que não serve", () => {
  const g = cleanPlayed({ title: "  Chrono   Trigger ", date: "2026-02-28", platform: "SNES", rating: "5", hours: "", appid: "x",
    image: "https://evil.example/a.jpg", extra: 1 });
  assert.equal(g.title, "Chrono Trigger");
  assert.deepEqual([g.rating, g.hours, g.appid, g.image, g.extra], [5, null, null, null, undefined]);
  assert.ok(cleanPlayed({ title: "a", date: "2026-01-01", image: "https://upload.wikimedia.org/a.jpg" }).image);
  assert.throws(() => cleanPlayed({ title: "", date: "2026-01-01" }), /nome/);
  assert.throws(() => cleanPlayed({ title: "a", date: "2026-02-30" }), /Data/);
  assert.equal(mainGenre(["jogo eletrônico de ação", "Survival horror"]), "Terror");
  assert.equal(mainGenre([]), "");
  assert.equal(readClaims({ P577: [{ mainsnak: { datavalue: { value: { time: "+2011-01-01T00:00:00Z" } } } }, { mainsnak: { datavalue: { value: { time: "+2002-10-29T00:00:00Z" } } } }] }).year, 2002);
});

test("retrospectiva: contas do ano", () => {
  const g = (title, date, more) => ({ title, date, addedAt: 0, ...more });
  const s = yearStats([
    g("C", "2026-07-25", { year: 2002, series: "GTA", hours: 20 }), g("A", "2026-01-03", { year: 1999, rating: 4, platform: "PS1" }),
    g("B", "2026-07-21", { year: 2026, rating: 5 }), g("Outro ano", "2025-07-01"),
  ], 2026);
  assert.deepEqual(s.games.map((x) => x.title), ["A", "B", "C"]);
  assert.deepEqual(s.gaps.map((x) => x.days), [199, 4]);
  assert.deepEqual(s.topMonths, [6]);
  assert.deepEqual([s.hours, s.rating, s.previous, s.oldest.title, s.newest.title], [20, 4.5, 1, "A", "B"]);
  assert.ok(s.achievements.some((a) => a.title === "Virada rápida"));
  const empty = yearStats([], 2026);
  assert.deepEqual([empty.games.length, empty.topMonths, empty.longest, empty.achievements], [0, [], null, []]);
  assert.equal(seasonYear(new Date(2026, 11, 5)), 2026);
  assert.equal(seasonYear(new Date(2027, 0, 5)), 2026);
  assert.equal(seasonYear(new Date(2027, 5, 5)), null);
});
