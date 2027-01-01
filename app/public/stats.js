// Números da retrospectiva. Sem DOM: o teste do servidor também usa.

const DAY = 864e5;
export const toDate = (s) => new Date(s + "T00:00:00Z");
export const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
export const WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
export const joinE = (l) => (l.length > 1 ? l.slice(0, -1).join(", ") + " e " + l.at(-1) : l[0] || "");

/** Em dezembro, a do ano atual; em janeiro, a do ano que acabou; fora disso, null. */
export function seasonYear(now = new Date()) {
  return now.getMonth() === 11 ? now.getFullYear() : now.getMonth() === 0 ? now.getFullYear() - 1 : null;
}

/** [["GTA", 5], ...] do maior para o menor, ignorando quem não tem o dado. */
export function count(games, of) {
  const m = new Map();
  for (const g of games) { const v = of(g); if (v) m.set(v, (m.get(v) || 0) + 1); }
  return [...m].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
}

const top = (counts) => { const max = Math.max(...counts); return max ? counts.flatMap((c, i) => (c === max ? [i] : [])) : []; };

export function yearStats(all, year) {
  const games = all.filter((g) => g.date.startsWith(year + "-")).sort((a, b) => a.date.localeCompare(b.date) || a.addedAt - b.addedAt);
  const gaps = games.slice(1).map((g, i) => ({ game: g, prev: games[i], days: Math.round((toDate(g.date) - toDate(games[i].date)) / DAY) }));
  const byMonth = MONTHS.map((_, m) => games.filter((g) => toDate(g.date).getUTCMonth() === m));
  const byWeekday = WEEKDAYS.map((_, d) => games.filter((g) => toDate(g.date).getUTCDay() === d));
  const dated = games.filter((g) => g.year && g.year <= year).sort((a, b) => a.year - b.year);
  const rated = games.filter((g) => g.rating);
  const s = {
    year, games, gaps, byMonth, byWeekday,
    dlcs: games.filter((g) => g.dlc).length,
    hours: games.reduce((n, g) => n + (g.hours || 0), 0),
    withHours: games.filter((g) => g.hours).length,
    rating: rated.length ? rated.reduce((n, g) => n + g.rating, 0) / rated.length : null,
    previous: all.filter((g) => g.date.startsWith(year - 1 + "-")).length,
    topMonths: top(byMonth.map((l) => l.length)),
    topWeekdays: top(byWeekday.map((l) => l.length)),
    platforms: count(games, (g) => g.platform),
    series: count(games, (g) => g.series),
    studios: count(games, (g) => g.studio),
    genres: count(games, (g) => g.genre),
    decades: count(games, (g) => g.year && `Anos ${Math.floor(g.year / 10) * 10}`),
    oldest: dated[0] || null, newest: dated.at(-1) || null,
    longest: gaps.reduce((a, b) => (!a || b.days > a.days ? b : a), null),
    shortest: gaps.reduce((a, b) => (!a || b.days < a.days ? b : a), null),
  };
  s.achievements = achievements(s);
  return s;
}

function achievements(s) {
  const { games, year } = s, out = [];
  const add = (ok, icon, title, text) => { if (ok) out.push({ icon, title, text }); };
  const best = s.topMonths[0], monthMax = best === undefined ? 0 : s.byMonth[best].length;
  const [serie, serieN] = s.series[0] || [], first = games[0], last = games.at(-1);
  const long = games.filter((g) => g.hours >= 50).sort((a, b) => b.hours - a.hours)[0];
  const fresh = games.filter((g) => g.year === year);
  const span = s.oldest ? s.newest.year - s.oldest.year : 0;
  add(monthMax >= 3, "fire", `${cap(MONTHS[best])} em chamas`, `${monthMax} jogos zerados no mesmo mês.`);
  add(serieN >= 3, "heart", "Fã de carteirinha", `${serieN} jogos da série ${serie} no ano.`);
  add(s.shortest && s.shortest.days <= 5, "bolt", "Virada rápida", s.shortest && (s.shortest.days
    ? `${s.shortest.game.title} só ${days(s.shortest.days)} depois de ${s.shortest.prev.title}.`
    : `${s.shortest.prev.title} e ${s.shortest.game.title} no mesmo dia.`));
  add(span >= 15, "hourglass", "Máquina do tempo", `De ${s.oldest?.year} a ${s.newest?.year}: ${span} anos de games.`);
  add(s.oldest && year - s.oldest.year >= 20, "gem", "Arqueologia", `${s.oldest?.title} saiu ${year - s.oldest?.year} anos antes de você zerar.`);
  add(fresh.length, "star", "Fresquinho", fresh.length > 1 ? `${fresh.length} lançamentos de ${year} zerados no próprio ano.` : `${fresh[0]?.title} saiu e foi zerado em ${year}.`);
  add(s.platforms.length >= 3, "pad", "Multiplataforma", `Zerou em ${s.platforms.length} plataformas: ${joinE(s.platforms.map((p) => p[0]))}.`);
  add(long, "moon", "Sem pressa", `${long?.hours} horas em ${long?.title}.`);
  add(s.byMonth.every((l) => l.length), "calendar", "Mês sim, mês também", "Pelo menos um jogo zerado em cada mês.");
  add(games.length >= 12, "trophy", "Média de um por mês", `${games.length} jogos em 12 meses.`);
  add(first && first.date <= `${year}-01-07`, "flag", "Largada", `${first?.title} já na primeira semana do ano.`);
  add(last && last.date >= `${year}-12-26`, "flag", "No apagar das luzes", `${last?.title} na última semana do ano.`);
  return out;
}

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
export const days = (n) => (n === 1 ? "1 dia" : `${n} dias`);
