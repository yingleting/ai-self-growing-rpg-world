# my-ai-game

Write one sentence, and a world you can walk into grows from it.

You describe the place you want: salt and a lighthouse by the sea, a mining town in the rain, a city that only opens at night. The program lays an atlas from that sentence, names what belongs there, and sets people and matters in place. A cell you have not entered stays fog until you walk in. At the rim of this land, the next land grows.

The game is playable with no language model. With a model, names, sightings, and talk follow your sentence more closely. The default language is English; you can switch to Chinese on the title page or in Settings.

[中文说明](README_zh.md)

## How the world grows

A new game is not a level select. You hand over a paragraph.

1. **Tone first.** The program reads the mood of the place, what is already true, what must not be broken, and how wide the land is. Color follows the same paragraph: paper, ink, quest, shop, and foe stay apart instead of muddying into one.
2. **Then the atlas.** Cells start as town, village, or wild. Towns keep their distance. Villages tend to sit beside towns. Wild ground lies further out. The first world always starts you in a village next to a town.
3. **Names on demand.** The world name, the newcomer's name, and the next places you must reach come from the naming tool first. Other cells wait until you walk in. If the model invents a name somewhere else, it is thrown away.
4. **People and matters follow the map.** Each world has a few hardest foes. The main line walks you through every town and at least half the villages, knocks down mid bosses, and only at the end faces a locked room. Ordinary two-step jobs do not stretch across half the map; if the road is long, someone on the way will speak.
5. **A cell opens when you enter.** Only the starting cell is laid out at the beginning. Roads, people, merchants, usable things, and blocking monsters belong to that cell. Unlaid places stay fog on the atlas.
6. **Past the rim, another world.** Walk off this atlas and a seam leads to the next land. That land still grows from your original sentence, plus which side you came from.

No two runs are the same. The same sentence again uses a new seed: town and village places, names, and errands change. Change one character, and the tone and colors change with it.

## After you walk in

The page is a sheet of paper: status on top, a one-glyph-one-place map in the middle, and what just happened below. Tabs hold the atlas, bag, quests, and help.

The first world starts in a village. A guide speaks first: who you are, how you know each other, what recently happened, then the first small village job. You may walk away; the game will not accept for you. The village teaches finding someone, fighting, healing, and trade, then lets you leave. Later worlds start in the first town and do not repeat that lesson.

A quest is two parts: first what the other person said, then what you must do now. Accept and turn in during talk. Visits and deliveries go to the right person on the spot; after a knockdown you return to the one who asked. You may refuse the main line; the status bar still shows the current step.

Death does not wipe progress. You return to the starting cell of this world, HP fills, and half your gold is gone.

Switching language changes the interface, hints, live quest briefs, and later new names. Names already in the save are not regenerated. When a name is on screen, it is shown in the current language by sound: Jim becomes 吉姆, 赵林 becomes zhao lin. Both forms are stored, so switching back and forth does not transliterate again. Lines already written in the journal stay as they were.

## Run it yourself

To hand the game to someone else, use the play folder and double-click `启动my-ai-game.bat`. Node does not need to be installed first. `怎么玩.txt` in that folder is a shorter page.

To work on the code, in this directory:

```bash
npm install
npm run dev
```

Open `http://localhost:5173`. Typecheck is `npm run typecheck`. Tests are `npm test`. Tests use a temporary database and do not touch a save you are playing.

Finer rules, numbers, and file duties are in [设计记录.md](设计记录.md).

### Model

On the first page or in Settings you can fill the API URL, key, and model name. They are written to `config.json` beside the game. You can play with them blank.

If the key is wrong, the quota is gone, requests are too dense, the service cannot be reached, or the wait is too long: starting a game, walking into an unlaid cell, or leaving the world rim stops and rolls back, and the half-built piece is cleared. Talk, sightings, and similar side calls fall back to plain sentences and do not kick you to the title page.

## Play folder

The play folder is a copy of the current code, kept outside the source tree. A rebuild overwrites the page, server, and starter, and keeps existing `data` and `config.json`.

The play folder holds:

- `www`: the built page
- `server`: the program that runs the world, including `schema.sql`, without tests
- `runtime\node.exe`: a Node that can run alone
- `start.mjs`, `启动my-ai-game.bat`, `怎么玩.txt`, `config.example.json`

`start.mjs` listens only on `127.0.0.1:17373`. With `VERGE_NO_OPEN=1` it does not open a browser.

Rebuild:

```bash
npx vite build --outDir "<play folder>/www" --emptyOutDir
```

Then copy `server` in (without `*.test.ts`), copy only `config.example.json`, and copy this machine's Node 24 `node.exe` to `runtime\node.exe`. Do not copy `config.json` or a save. This pack used v24.15.0.
