# Play folder

The play folder is a copy of the current code for people who should not install Node. It lives outside this source tree. A rebuild overwrites the page, server, and starter, and keeps existing `data` and `config.json`.

It holds:

- `www`: the built page
- `server`: the program that runs the world, including `schema.sql`, without tests
- `runtime\node.exe`: a Node that can run alone
- `start.mjs`, `启动ai-self-growing-rpg-world.bat`, `怎么玩.txt`, `config.example.json`

Starter files for a new pack are in [`pack/`](pack/).

`start.mjs` listens only on `127.0.0.1:17373`. With `VERGE_NO_OPEN=1` it does not open a browser.

## Rebuild

```bash
npx vite build --outDir "<play folder>/www" --emptyOutDir
```

Then copy `server` in (without `*.test.ts`), copy `pack/start.mjs`, `pack/启动ai-self-growing-rpg-world.bat`, and `pack/怎么玩.txt`, copy only `config.example.json`, and copy this machine's Node 24 `node.exe` to `runtime\node.exe`. Do not copy `config.json` or a save. This pack used v24.15.0.

On Windows, [`pack/build-play.ps1`](pack/build-play.ps1) does those copies. Pass the play folder path. It does not touch an existing `config.json` or `data`.
