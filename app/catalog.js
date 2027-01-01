// Partes puras do catálogo: leitura da lista da Steam e filtros.

/** Linhas da busca da Steam (HTML) -> [{ appid, name, tags }] */
export function parseSteamRows(html) {
  return String(html).split("<a href=").slice(1).flatMap((row) => {
    const appid = Number(row.match(/data-ds-appid="(\d+)/)?.[1]);
    const name = row.match(/class="title">([^<]*)</)?.[1];
    if (!appid || !name) return [];
    const tags = (row.match(/data-ds-tagids="\[([\d,]*)\]"/)?.[1] || "").split(",").filter(Boolean).map(Number);
    return [{ appid, name: name.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'"), tags }];
  });
}

/** "12.4 GB", "700 MB", "1,5 TB" -> GB (null se não der para ler) */
export function sizeGB(text) {
  const m = String(text ?? "").match(/(\d+(?:[.,]\d+)?)\s*([KMGT])i?B/i);
  if (!m) return null;
  return Number(m[1].replace(",", ".")) * { K: 1 / 1024 ** 2, M: 1 / 1024, G: 1, T: 1024 }[m[2].toUpperCase()];
}

/** Filtros que valem para cada opção de download (antes de agrupar por jogo). */
export function filterItems(items, { tokens = [], source = "", min = 0, max = Infinity }) {
  const bySize = min > 0 || max < Infinity;
  return items.filter((it) => {
    if (source && it.sourceId !== source) return false;
    if (!tokens.every((t) => it.key.includes(t))) return false;
    if (!bySize) return true;
    const gb = sizeGB(it.fileSize);
    return gb !== null && gb >= min && gb < max;
  });
}

const byLatest = (a, b) => String(b.latest || "").localeCompare(String(a.latest || ""));
const SORTS = {
  popular: (a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || byLatest(a, b),
  recent: byLatest,
  name: (a, b) => a.title.localeCompare(b.title, "pt-BR", { numeric: true }),
};

/** Ordena os jogos; numa busca, os que começam com o termo vêm primeiro. */
export function sortGames(games, sort, firstToken) {
  const cmp = SORTS[sort] || SORTS.popular;
  const prefix = (g) => (firstToken && !g.key.startsWith(firstToken) ? 1 : 0);
  return games.sort((a, b) => prefix(a) - prefix(b) || cmp(a, b) || 0);
}
