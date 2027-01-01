// Jogos zerados: lista por ano, cadastro e chamada da retrospectiva. Usa $, esc, api, toast, cover... do index.html.
let played = { games: [], goty: {} }, editing = null, pick = {}, newCover = null, polls = 0;
const dayLabel = (d) => new Date(d + "T00:00:00Z").toLocaleDateString("pt-BR", { day: "numeric", month: "short", timeZone: "UTC" });
const nGames = (n) => `${n} ${n === 1 ? "jogo" : "jogos"}`;
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const PLATFORMS = ["PC", "PlayStation", "PlayStation 2", "PlayStation 3", "PlayStation 4", "PlayStation 5", "PSP", "PS Vita", "Xbox", "Xbox 360", "Xbox One", "Xbox Series",
  "NES", "Super Nintendo", "Nintendo 64", "GameCube", "Wii", "Wii U", "Nintendo Switch", "Nintendo Switch 2", "Game Boy", "Game Boy Color", "Game Boy Advance", "Nintendo DS", "Nintendo 3DS",
  "Master System", "Mega Drive", "Sega Saturn", "Dreamcast", "Arcade", "Android", "iOS"];
$("#platforms").innerHTML = PLATFORMS.map((p) => `<option value="${p}">`).join("");

/** Capa de um zerado: a URL já vem pronta do servidor. */
const playedCover = (g) => `<span class="cover" data-src="${esc(g.cover || "")}"><span class="ph">${esc(g.title)}</span></span>`;
function paintPlayed(root) { root.querySelectorAll(".cover[data-src]").forEach((c) => loadImg(c, [c.dataset.src])); }

async function fetchPlayed() { played = await api("/api/played"); return played; }

async function loadPlayed() {
  try { await fetchPlayed(); } catch (err) { toast(err.message, true); return; }
  const box = $("#played"), years = [...new Set(played.games.map((g) => g.date.slice(0, 4)))].sort().reverse();
  box.innerHTML = years.map((y) => {
    const l = played.games.filter((g) => g.date.startsWith(y)).sort((a, b) => b.date.localeCompare(a.date) || b.addedAt - a.addedAt);
    return `<div class="shelf-head"><h2 class="shelf">${y}<small>${nGames(l.length)}</small></h2><a class="btn small" href="retro.html?ano=${y}">Ver retrospectiva</a></div>
      <div class="grid">${l.map((g) => `<button class="tile" data-played="${g.id}">${playedCover(g)}<span class="name">${esc(g.title)}</span>
        <span class="sub">${[dayLabel(g.date), esc(g.platform), played.goty[y] === g.id && "jogo do ano"].filter(Boolean).join(" · ")}</span>
        ${g.rating ? `<span class="stars" role="img" aria-label="Nota ${g.rating} de 5">${"★".repeat(g.rating)}</span>` : ""}</button>`).join("")}</div>`;
  }).join("") || `<div class="empty"><h3>Qual foi o último jogo que você zerou?</h3>Registre aqui qualquer jogo: de emulador, de console ou do PC, mesmo fora das suas fontes. No fim do ano, eles viram a sua retrospectiva.<br><button class="btn" data-new>Registrar jogo</button></div>`;
  paintPlayed(box);
  // capa e dados chegam em segundo plano
  if (played.games.some((g) => !g.enriched) && polls++ < 20) setTimeout(() => { if (view === "played" && !$("#pdlg").open) loadPlayed(); }, 4000);
}

// ---------- cadastro
function setStars(n) { $("#pstars").dataset.n = n; $("#pstars").querySelectorAll("button").forEach((b, i) => { b.classList.toggle("f", i < n); b.setAttribute("aria-pressed", i + 1 === n); }); }
function formCover(src, title) { $("#pcover .cover").outerHTML = playedCover({ cover: src, title: title || "Sem capa ainda" }); paintPlayed($("#pcover")); }

function openPlayed(g = {}) {
  editing = g.id ? g : null; newCover = null;
  pick = { appid: g.appid || null, qid: g.qid || null, image: g.image || null };
  $("#pform").reset(); $("#psug").innerHTML = "";
  $("#pform h2").textContent = editing ? "Editar jogo zerado" : "Registrar jogo zerado";
  for (const k of ["title", "platform", "hours", "note", "year", "genre", "studio", "series"]) $("#pform").elements[k].value = g[k] ?? "";
  $("#pform").elements.date.value = g.date || today();
  $("#pform").elements.dlc.checked = !!g.dlc;
  setStars(g.rating || 0);
  formCover(g.cover || (g.appid ? `/covers/${g.appid}/cover` : ""), g.title);
  $("#pdel").hidden = !editing;
  $("#pdlg").showModal();
  if (!g.title) $("#pform").elements.title.focus();
}

let sugT, sugReq = 0;
$("#pform").elements.title.addEventListener("input", (e) => {
  clearTimeout(sugT);
  const q = e.target.value.trim(), req = ++sugReq;
  if (q.length < 2) { $("#psug").innerHTML = ""; return; }
  sugT = setTimeout(async () => {
    const list = await api("/api/played/lookup?q=" + encodeURIComponent(q)).catch(() => []);
    if (req !== sugReq) return; // continuou digitando
    $("#psug").innerHTML = list.map((i, n) => `<button type="button" data-n="${n}">${i.thumb ? `<img src="${esc(i.thumb)}" alt="" referrerpolicy="no-referrer">` : `<span class="no"></span>`}<span>${esc(i.title)}${i.year ? ` <small>${i.year}</small>` : ""}</span><small>${esc(i.from)}</small></button>`).join("")
      || `<p class="hint">Não achei esse nome. Pode salvar assim mesmo e enviar uma capa.</p>`;
    $("#psug").onclick = (ev) => {
      const b = ev.target.closest("button"); if (!b) return;
      const i = list[b.dataset.n], f = $("#pform").elements;
      pick = { appid: i.appid || null, qid: i.qid || null, image: i.image || null };
      f.title.value = i.title; f.year.value = i.year || "";
      f.genre.value = f.studio.value = f.series.value = ""; // o servidor preenche com os do jogo escolhido
      if (!newCover) formCover(i.appid ? `/covers/${i.appid}/cover` : i.image, i.title);
      $("#psug").innerHTML = ""; f.platform.focus();
    };
  }, 450);
});
$("#pstars").onclick = (e) => { const n = Number(e.target.dataset.r); if (n) setStars(n === Number($("#pstars").dataset.n) ? 0 : n); };

/** Reduz a imagem escolhida e converte para JPEG. */
async function takeCover(file) {
  if (!file?.type.startsWith("image/")) return;
  try {
    const bmp = await createImageBitmap(file), k = Math.min(1, 700 / bmp.width, 1050 / bmp.height), cv = document.createElement("canvas");
    cv.width = bmp.width * k; cv.height = bmp.height * k;
    cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
    newCover = await new Promise((r) => cv.toBlob(r, "image/jpeg", 0.86));
    formCover(URL.createObjectURL(newCover));
  } catch { toast("Não consegui abrir essa imagem. Tente JPG ou PNG.", true); }
}
$("#pfile").onchange = (e) => { takeCover(e.target.files[0]); e.target.value = ""; };
$("#pdlg").addEventListener("paste", (e) => { const f = [...e.clipboardData.files].find((x) => x.type.startsWith("image/")); if (f) { e.preventDefault(); takeCover(f); } });
$("#pcancel").onclick = () => $("#pdlg").close();
$("#pform").onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements, b = $("#psave"), body = { ...pick, dlc: f.dlc.checked, rating: Number($("#pstars").dataset.n) };
  for (const k of ["title", "date", "platform", "hours", "note", "year", "genre", "studio", "series"]) body[k] = f[k].value;
  b.disabled = true;
  try {
    const g = await api("/api/played" + (editing ? "/" + editing.id : ""), { method: editing ? "PUT" : "POST", body });
    editing = { ...editing, ...g }; // se só a capa falhar, salvar de novo não duplica o jogo
    if (newCover) {
      const res = await fetch(`/api/played/${g.id}/cover`, { method: "PUT", body: newCover });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "A capa não foi salva");
    }
    $("#pdlg").close(); toast(`${g.title} está nos zerados`);
    polls = 0; view === "played" ? loadPlayed() : fetchPlayed();
  } catch (err) { toast(err.message, true); }
  b.disabled = false;
};
$("#pdel").onclick = async () => {
  if (!confirm(`Tirar “${editing.title}” dos zerados?`)) return;
  try { await api("/api/played/" + editing.id, { method: "DELETE" }); $("#pdlg").close(); toast("Registro apagado"); loadPlayed(); }
  catch (err) { toast(err.message, true); }
};
document.addEventListener("click", (e) => {
  if (e.target.closest("[data-new]")) openPlayed();
  const t = e.target.closest("[data-played]"); if (t) openPlayed(played.games.find((g) => g.id === t.dataset.played));
  const z = e.target.closest("[data-beat]"); if (z) openPlayed({ title: z.dataset.beat, appid: Number(z.dataset.appid) || null, platform: "PC" });
});
$("#pimport").onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = ""; if (!file) return;
  try {
    let body; try { body = JSON.parse(await file.text()); } catch { throw new Error("O arquivo não é um JSON válido"); }
    const r = await api("/api/played/import", { method: "POST", body });
    toast(`${nGames(r.added)} na lista${r.skipped ? `, ${r.skipped} já estavam` : ""}`); polls = 0; loadPlayed();
  } catch (err) { toast(err.message, true); }
};

// ---------- chamada no Início, em dezembro e janeiro
async function loadWrapup() {
  const { seasonYear } = await import("./stats.js"), y = seasonYear(), box = $("#wrapup");
  await fetchPlayed().catch(() => {});
  if (!y) { box.innerHTML = ""; return; }
  const l = played.games.filter((g) => g.date.startsWith(y + "-")), pics = l.filter((g) => g.cover).slice(-3);
  box.innerHTML = `<div class="wrapup"><div><h2>${l.length ? `Sua retrospectiva de ${y} está pronta` : `O que você zerou em ${y}?`}</h2>
    <p>${l.length ? `${nGames(l.length)} até os créditos. Veja o ano em números, capas e stories.` : "Registre os jogos do ano, inclusive os de emulador e console, e monte a sua retrospectiva."}</p>
    ${l.length ? `<a class="btn" href="retro.html?ano=${y}">Ver retrospectiva</a>` : `<button class="btn" data-go="played">Registrar jogos</button>`}</div>
    ${pics.length ? `<div class="fan" aria-hidden="true">${pics.map((g, i) => playedCover(g).replace("<span", `<span style="--i:${i}"`)).join("")}</div>` : ""}</div>`;
  paintPlayed(box);
}
