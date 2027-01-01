// Jogos zerados: validação do que chega da tela e leitura do Wikidata.

const text = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const IMAGE_HOSTS = /^https:\/\/(upload\.wikimedia\.org|[a-z0-9.-]+\.steamgriddb\.com)\//;

/** Só os campos conhecidos, já conferidos. Lança erro com mensagem para a tela. */
export function cleanPlayed(body) {
  const title = text(body?.title, 200);
  if (!title) throw new Error("Falta o nome do jogo");
  const date = String(body.date || "");
  const d = new Date(date + "T00:00:00Z");
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || isNaN(d) || d.toISOString().slice(0, 10) !== date) throw new Error("Data inválida");
  const number = (v, min, max) => {
    const n = Number(v);
    return v === "" || v == null || !Number.isFinite(n) || n < min || n > max ? null : n;
  };
  return {
    title, date,
    platform: text(body.platform, 40),
    dlc: body.dlc === true,
    rating: Math.round(number(body.rating, 1, 5) ?? 0) || null,
    hours: number(body.hours, 0, 99_999) || null,
    note: String(body.note ?? "").trim().slice(0, 500),
    year: Math.round(number(body.year, 1950, 2200) ?? 0) || null,
    genre: text(body.genre, 60),
    studio: text(body.studio, 80),
    series: text(body.series, 80),
    appid: Math.round(number(body.appid, 1, 1e10) ?? 0) || null,
    qid: /^Q\d+$/.test(body.qid) ? body.qid : null,
    image: IMAGE_HOSTS.test(body.image) ? body.image : null,
  };
}

// do mais específico ao mais genérico: "survival horror" + "ação" é Terror
const GENRES = [
  [/horror|terror/i, "Terror"], [/rpg|role-playing/i, "RPG"], [/luta|fighting|beat/i, "Luta"],
  [/corrida|racing/i, "Corrida"], [/esporte|sport|futebol/i, "Esportes"], [/plataforma|platform|metroidvania/i, "Plataforma"],
  [/estratégia|strategy|tático/i, "Estratégia"], [/quebra|puzzle/i, "Quebra-cabeça"], [/simula/i, "Simulação"],
  [/sobreviv|survival|sandbox/i, "Sobrevivência"], [/tiro|shooter/i, "Tiro"], [/ritm|rhythm|music/i, "Ritmo"],
  [/ação|action|aventura|adventure|hack/i, "Ação e aventura"],
];
/** Junta os gêneros da Steam e do Wikidata num nome só. */
export function mainGenre(labels) {
  const list = labels.filter(Boolean);
  const known = GENRES.find(([re]) => list.some((l) => re.test(l)));
  const first = (list[0] || "").replace(/^jogo eletrônico de /i, "");
  return known?.[1] ?? first.charAt(0).toUpperCase() + first.slice(1);
}

/** Ano de lançamento mais antigo e os ids ligados a um item do Wikidata. */
export function readClaims(claims = {}) {
  const values = (p) => (claims[p] || []).map((c) => c.mainsnak?.datavalue?.value).filter(Boolean);
  const years = values("P577").map((v) => Number(v.time?.slice(1, 5))).filter(Boolean);
  return {
    year: years.length ? Math.min(...years) : null,
    series: values("P179").map((v) => v.id),
    studios: values("P178").map((v) => v.id),
    genres: values("P136").map((v) => v.id),
  };
}
