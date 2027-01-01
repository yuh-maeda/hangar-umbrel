<p align="center">
  <img src="app/public/icon.svg" width="88" alt="Ícone do Hangar">
</p>

<h1 align="center">Hangar</h1>

<p align="center">
  Um hangar de jogos para o seu servidor de casa.<br>
  Baixe uma vez, guarde na rede e instale em qualquer PC da casa.
</p>

<p align="center">
  <img alt="umbrelOS" src="https://img.shields.io/badge/umbrelOS-app-5351FB">
  <img alt="Versão" src="https://img.shields.io/badge/vers%C3%A3o-0.3.0-f0a93a">
  <img alt="Licença MIT" src="https://img.shields.io/badge/licen%C3%A7a-MIT-5cc28a">
</p>

---

## Por que o Hangar existe

Baixar jogo no PC tem alguns problemas:

- O computador precisa ficar ligado horas, às vezes a noite toda, só para baixar.
- Cada PC da casa baixa o mesmo jogo de novo, gastando internet e tempo.
- O instalador ocupa espaço no SSD do PC mesmo depois de instalado o jogo.
- Formatou o PC? Precisa baixar tudo de novo.

O **Hangar** passa esse trabalho para o servidor caseiro. Ele roda no
[umbrelOS](https://umbrel.com), fica ligado 24 horas, baixa os jogos sozinho e
guarda tudo numa pasta compartilhada na rede. Qualquer computador da casa abre
essa pasta e instala dali, sem baixar de novo.

Assim como um hangar guarda aviões até a hora de voar, o Hangar guarda os seus
jogos até a hora de instalar.

## O que ele faz

- **Fontes de download**: você adiciona listas em JSON com os jogos disponíveis.
  O formato é o mesmo das fontes do [Hydra Launcher](https://github.com/hydralauncher/hydra),
  então as listas que funcionam lá funcionam aqui.
- **Populares**: os mais vendidos da Steam que existem nas suas fontes.
- **Catálogo**: todos os jogos das fontes, com busca pelo nome, ordem (populares,
  recentes ou nome) e filtros de gênero, fonte e tamanho. Várias versões do
  mesmo jogo aparecem juntas.
- **Extração automática**: `.zip`, `.rar` e `.7z`, inclusive em partes, são
  extraídos ao terminar e o compactado é apagado. Se a extração falhar, o
  original fica. Downloads que trazem um `.exe` ao lado do compactado não são
  mexidos, porque ali ele costuma ser parte do jogo.
- **Capas e detalhes**: mostra a capa, a descrição, os gêneros, a nota do
  Metacritic, as capturas de tela e os requisitos mínimos, tudo puxado da Steam
  e guardado no servidor. Jogos fora da Steam usam a capa do SteamGridDB (com uma
  chave grátis, em Fontes → Contas) ou da Wikipédia.
- **Zerados**: registre o que você terminou, de qualquer plataforma, inclusive
  emuladores e consoles. Digite o nome e escolha na lista: capa, ano, série,
  gênero e estúdio vêm sozinhos. Dá para enviar a sua própria capa.
- **Retrospectiva**: os zerados de cada ano viram uma página com prateleira de
  caixas, calendário, rankings, conquistas, jogo do ano e stories. Ela aparece no
  Início em dezembro e janeiro, e fica sempre disponível em **Zerados**.
- **Temas**: laranja, clássico (o visual antigo), azul, vermelho, branco e preto, preto e branco, e XMB, com
  as ondas do PSP e uma cor para cada mês. A escolha vale por aparelho.
- **Downloads no servidor**: baixa por torrent, magnet ou link direto (HTTP)
  com o [aria2](https://aria2.github.io). Dá para pausar, continuar e tentar de
  novo, e a fila continua depois de reiniciar o servidor.
- **Biblioteca na rede**: tudo vai para `Downloads/Jogos` no umbrelOS, que dá
  para abrir pelo app Arquivos ou como pasta compartilhada no Windows, Linux e macOS.
- **Funciona no celular**: dá para escolher e acompanhar downloads pelo celular,
  de qualquer lugar da casa.

## O que ele não faz

O Hangar **não é um launcher**. Ele não executa jogos, não instala nada no PC,
não tem conta, conquistas de jogos ou recursos sociais. A ideia é ser leve o bastante
para rodar num notebook antigo ao lado de outros apps do Umbrel: o app usa
cerca de 30 MB de memória, mais o aria2 durante os downloads.

## Como funciona

```
 ┌─────────────┐     busca e escolhe      ┌──────────────────────────────┐
 │ celular/PC  │ ───────────────────────► │ Hangar (no umbrelOS)         │
 │ (navegador) │ ◄─── progresso, capas ── │  • lê as fontes (JSON)       │
 └─────────────┘                          │  • busca capas na Steam      │
                                          │  • baixa com o aria2         │
                                          └──────────────┬───────────────┘
                                                         │ salva em
                                                         ▼
 ┌─────────────┐   pasta compartilhada    ┌──────────────────────────────┐
 │ PCs da casa │ ◄─────────────────────── │ Downloads/Jogos (no HD)      │
 └─────────────┘     (SMB / Arquivos)     └──────────────────────────────┘
```

## Instalação no umbrelOS

Este repositório é também uma **loja comunitária do Umbrel**.

1. No Umbrel, abra a **App Store**, toque em **⋯** e depois em **Community App Stores**.
2. Cole o endereço deste repositório:
   ```
   https://github.com/yuh-maeda/hangar-umbrel
   ```
3. Abra a loja **Apps do Yuri** e instale o **Hangar**.
4. Para acessar os jogos pela rede: no app **Arquivos**, entre em
   **Downloads → Jogos**, clique com o botão direito e escolha
   **Compartilhar na rede**.

## Primeiros passos

1. Na aba **Fontes**, cole o link do JSON de uma fonte.
2. Em **Início** aparecem os jogos mais recentes. Em **Catálogo** você procura e filtra.
3. Toque na capa, escolha uma opção de download e acompanhe em **Downloads**.
4. Quando terminar, o jogo aparece na **Biblioteca** e na pasta da rede.

### Formato de uma fonte

```json
{
  "name": "Minha fonte",
  "downloads": [
    {
      "title": "Nome do Jogo v1.2",
      "uris": ["magnet:?xt=urn:btih:...", "https://exemplo.com/jogo.zip"],
      "fileSize": "12.4 GB",
      "uploadDate": "2026-11-28T00:00:00Z"
    }
  ]
}
```

### Lista de zerados

Em **Zerados**, **Exportar** baixa a lista em JSON e **Importar lista** aceita o
mesmo formato. Só `title` e `date` são obrigatórios; jogos repetidos são pulados.
As capas enviadas por você não vão no arquivo.

```json
{ "games": [{ "title": "Chrono Trigger", "date": "2026-06-14", "platform": "Super Nintendo", "hours": 26, "rating": 5 }] }
```

## Configuração

As opções ficam em `yuri-hangar/docker-compose.yml`:

| Variável | Padrão | O que faz |
|---|---|---|
| `GAMES_SUBDIR` | `Jogos` | Subpasta dentro de `Downloads` |
| `MAX_CONCURRENT_DOWNLOADS` | `2` | Quantos downloads ao mesmo tempo |
| `SEED_TIME_MINUTES` | `0` | Minutos semeando depois de concluir (0 = para logo) |
| `MAX_DOWNLOAD_LIMIT` | `0` | Limite de banda, por exemplo `5M` (0 = sem limite) |
| `SOURCES_REFRESH_HOURS` | `24` | De quantas em quantas horas as fontes são atualizadas |

A porta `6885` (TCP e UDP) é usada pelo BitTorrent. Liberar essa porta no
roteador deixa os torrents mais rápidos, mas não é obrigatório.

## Estrutura do repositório

```
umbrel-app-store.yml           loja comunitária ("Apps do Yuri")
yuri-hangar/
  umbrel-app.yml               manifesto do app no Umbrel
  docker-compose.yml           serviço, portas e pastas
app/
  server.js                    API, fontes, capas e controle do aria2 (Node 22, sem dependências)
  extract.js                   extração com o 7-Zip
  catalog.js                   filtros do catálogo e lista da Steam
  test/                        testes (npm test)
  played.js                    registro dos jogos zerados
  public/index.html            interface web
  public/style.css             visual
  public/themes.css, theme.js  cores e troca de tema
  public/zerados.js            tela de jogos zerados
  public/retro.html            retrospectiva do ano
  public/stats.js              contas da retrospectiva
  public/icon.svg              ícone
  Dockerfile                   imagem com Node + aria2 + 7-Zip
.github/workflows/docker.yml   publica a imagem no GitHub (amd64 e arm64)
```

## Desenvolvimento

Precisa de Node 20 ou mais novo, do aria2 e do [7-Zip](https://7-zip.org) (comando `7zz`,
ou o caminho dele na variável `SEVENZIP`).

```bash
sudo apt install aria2        # macOS: brew install aria2
cd app
DATA_DIR=./.data DOWNLOAD_DIR=./.downloads PORT=3000 node server.js
```

Abra `http://localhost:3000`.

### Publicar uma nova versão

1. Atualize a versão em `yuri-hangar/umbrel-app.yml`, `yuri-hangar/docker-compose.yml`
   e `app/package.json`.
2. Faça o commit **antes** de criar a tag (a imagem é gerada do commit da tag;
   o build falha se a tag não bater com a versão do `package.json`):
   ```bash
   git commit -am "versão 0.3.0"    # primeiro o commit com o código novo
   git push && git tag v0.3.0 && git push origin v0.3.0
   ```
3. O GitHub Actions publica `ghcr.io/yuh-maeda/hangar:0.3.0`. Na primeira vez,
   deixe o pacote como **Public** em *Packages → hangar → Package settings*,
   senão o Umbrel não consegue baixar a imagem.

## Próximos passos

- [ ] Suporte a hosts como Gofile, Mediafire e 1fichier
- [ ] Integração com Real-Debrid e TorBox
- [x] Extrair arquivos compactados automaticamente ao terminar
- [ ] Avisar no celular quando um download terminar
- [ ] Histórico dos downloads concluídos

## Aviso

O Hangar não hospeda nem distribui jogos. Ele só baixa o que estiver nas fontes
que **você** adicionar. Use apenas fontes e conteúdos que você tem direito de baixar.

## Créditos e licença

Projeto independente, sem vínculo com o Hydra Launcher nem com a Valve. O
formato das fontes é compatível com o do
[Hydra Launcher](https://github.com/hydralauncher/hydra) (MIT, Los Broxas), e
as capas e informações vêm da loja da Steam.

Distribuído sob a licença [MIT](LICENSE).
