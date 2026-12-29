# The approach

This game is a small, playable example of one way to put automatic generation into a game.

The model does not run the world. The code does. The model writes tone, voice, and sightings. Names, damage, prices, and whether a quest is done stay in tables and rules.

You can copy this split into another game without copying the combat, the bag, or the village lesson.

## Five rules

1. **One paragraph sets the land.** The opening lines decide mood, what is already true, what must not be broken, the size of the atlas, and the colors. Change one character, and the tone changes with it.
2. **Names come from one naming tool.** Only `server/tools/name.ts` may invent a name. Every later step looks the stored name up by id. If the model invents a name somewhere else, that name is thrown away.
3. **The code keeps the rules.** Damage, prices, durability, and quest completion are computed. The model may write how a person speaks, what a place looks like, and which affordable move a foe tries. It does not decide the numbers, and it does not see the player's choice before the foe picks.
4. **A cell opens when you enter.** The atlas is laid first: town, village, or wild. Only the starting cell is filled with roads, people, and blockers. Unvisited cells stay fog. Walking in generates that cell. Walking off the rim grows the next land from the same opening paragraph, plus the side you came from.
5. **No key is required.** With no model, the naming tool and the offline sentences still finish a world. A model makes names and talk follow the paragraph more closely. A bad key stops generation and rolls the half-built piece back. Side calls such as talk fall back to plain sentences.

## How to reuse it

Take the split, not the whole game.

- Keep a seed and a paragraph. Lay a coarse map before anyone walks.
- Generate local detail on enter, not the whole world at the start.
- Store names once. Never let a later model call rename a place that already exists.
- Let the model write text. Let the code write state.
- Keep an offline path, so the idea can be tried without a bill.

The live rules, numbers, and file duties are in [设计记录.md](设计记录.md). How to run the game is in [README.md](README.md).
