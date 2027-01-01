// Tema do Hangar. Roda no <head>, antes de pintar a tela, e vale para o app e a retrospectiva.
// A escolha fica neste navegador: o celular pode usar um tema e o PC, outro.
{
  const THEMES = [["laranja", "Laranja"], ["classico", "Clássico"], ["azul", "Azul"], ["vermelho", "Vermelho"], ["branco", "Branco e preto"], ["preto", "Preto e branco"], ["xmb", "XMB"]];
  // XMB: [matiz, saturação] de cada mês, de janeiro a dezembro, como no PSP
  const MONTHS = [[250, 0.012], [92, 0.1], [125, 0.11], [355, 0.12], [150, 0.11], [300, 0.1], [205, 0.09], [262, 0.15], [315, 0.14], [68, 0.11], [50, 0.06], [25, 0.15]];
  const root = document.documentElement;

  const read = () => { try { return localStorage.getItem("hangar-tema"); } catch { return null; } };
  function apply(id = read()) {
    if (!THEMES.some((t) => t[0] === id)) id = "laranja";
    const [hue, chroma] = MONTHS[new Date().getMonth()];
    root.dataset.theme = id;
    root.style.setProperty("--xh", hue);
    root.style.setProperty("--xc", chroma);
    const meta = document.querySelector('meta[name="theme-color"]'); // barra do navegador no celular
    if (meta) meta.content = { laranja: "#150a10", classico: "#1b2129", azul: "#080f1c", vermelho: "#140608", branco: "#f4f4f4", preto: "#0b0b0b" }[id] || `oklch(0.42 ${chroma} ${hue})`;
    return id;
  }
  window.hangarTheme = {
    list: THEMES,
    get: () => root.dataset.theme,
    set(id) { try { localStorage.setItem("hangar-tema", id); } catch { /* sem armazenamento: vale até fechar */ } apply(id); },
  };
  apply();
  addEventListener("storage", (e) => { if (e.key === "hangar-tema") apply(); });
  // página aberta na virada do mês
  document.addEventListener("visibilitychange", () => { if (!document.hidden) apply(root.dataset.theme); });
}
