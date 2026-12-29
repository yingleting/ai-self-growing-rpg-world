# ai-self-growing-rpg-world

Write one sentence. Walk into a world that grows as you enter it.

This is a small game built to show one split: **the model writes flavor, the code keeps the rules, and each cell is generated only when you walk in.** Walk off the edge, and the next land grows from the same sentence.

The game is playable with no language model. With a model, names, sightings, and talk follow your sentence more closely. Default language is English; Chinese is on the title page and in Settings.

[中文说明](README_zh.md) · [The approach](APPROACH.md) · [Windows play pack](https://github.com/yingleting/ai-self-growing-rpg-world/releases)

![Title page: write a few lines about the place you want to go](docs/title.png)

![A village cell on the one-glyph map](docs/play.png)

![The atlas: visited cells named, the rest still fog, the rim around the land](docs/atlas.png)

## Try it

**Windows, no Node install.** Download the zip from [Releases](https://github.com/yingleting/ai-self-growing-rpg-world/releases), unzip it, and double-click `启动ai-self-growing-rpg-world.bat`. The browser opens by itself. `怎么玩.txt` in that folder is a shorter page.

**From source** (Node 24):

```bash
npm install
npm run dev
```

Open `http://localhost:5173`. Leave the model blank if you only want to see a world grow.

Typecheck is `npm run typecheck`. Tests are `npm test`. Tests use a temporary database and do not touch a save you are playing.

## What to look at in the first minute

1. Write a place: salt and a lighthouse by the sea, a mining town in the rain, a city that only opens at night.
2. The atlas appears first. Unvisited cells stay fog.
3. Walk into a fog cell. That cell is generated then, not at the start.
4. Walk off the rim. The next land grows from the same sentence.

The five rules behind that, and how to copy the split into another game, are in [APPROACH.md](APPROACH.md).

## After you walk in

The page is a sheet of paper: status on top, a one-glyph-one-place map in the middle, and what just happened below. Tabs hold the atlas, bag, quests, and help.

The first world starts in a village. A guide speaks first. The village teaches finding someone, fighting, healing, and trade, then lets you leave. Later worlds start in the first town and do not repeat that lesson.

A quest is two parts: first what the other person said, then what you must do now. Accept and turn in during talk. Death does not wipe progress. You return to the starting cell of this world, HP fills, and half your gold is gone.

Switching language changes the interface, hints, live quest briefs, and later new names. Names already in the save are not regenerated. When a name is on screen, it is shown in the current language by sound: Jim becomes 吉姆, 赵林 becomes zhao lin. Lines already written in the journal stay as they were.

## Model

On the first page or in Settings you can fill the API URL, key, and model name. They are written to `config.json` beside the game. You can play with them blank.

If the key is wrong, the quota is gone, requests are too dense, the service cannot be reached, or the wait is too long: starting a game, walking into an unlaid cell, or leaving the world rim stops and rolls back, and the half-built piece is cleared. Talk, sightings, and similar side calls fall back to plain sentences and do not kick you to the title page.

## For people changing the code

Read [设计记录.md](设计记录.md) before changing a rule. How to rebuild the Windows play folder is in [PACK.md](PACK.md).

## License

[MIT](LICENSE)
