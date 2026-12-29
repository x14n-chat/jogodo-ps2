# jogodo-ps2

Ferramentas e arquivos auxiliares do jogo **Dragon Ball Z - Budokai 3 (USA) (Greatest Hits)** para PS2.

## App web (`index.html`)

Página estática que roda só no navegador — nenhum arquivo é enviado para servidor.

- **Extrator AFS** — abre `DATA_CMN.AFS`, `DATA_USA.AFS`, `ADX_USA.AFS` etc. direto do seu computador, lista as entradas (índice, offset, tamanho, tipo detectado: `.amb`, `.amt`, `.adx`, `.sfd`, ...) e permite baixar cada entrada ou tudo em `.zip`. Os AFS do jogo não guardam nomes de arquivo; o tipo é detectado pelos primeiros bytes, igual ao `tools/assets/afs.py` do projeto de decomp.
- **Estúdio 3D** — carrega modelos `.glb`, `.gltf` ou `.obj` já convertidos, gira a câmera, aplica escala, cor e wireframe, e exporta de volta em `.glb` ou `.obj`.

Para abrir localmente: abra `index.html` no navegador (precisa de internet para carregar o three.js do CDN). Também pode ser publicado via GitHub Pages.

## Conteúdo

- `Dragon Ball Z - Budokai 3 (USA) (Greatest Hits)/SYSTEM.CNF` — configuração de boot
- `Dragon Ball Z - Budokai 3 (USA) (Greatest Hits)/cache.lst` — lista de cache
- `Dragon Ball Z - Budokai 3 (USA) (Greatest Hits)/MODULES/` — módulos IRX (drivers de som, controle e Memory Card)

## Observação

Os arquivos grandes do jogo (imagem `.iso`, `.afs`, `.sfd` e o executável `SLUS_209.98`) **não** estão neste repositório: passam do limite de 100 MB por arquivo do GitHub e são conteúdo protegido por direitos autorais. O `.gitignore` bloqueia esses arquivos.
