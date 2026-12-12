# xiaomiu-prime — a battle.training bot

`xiaomiu-prime` is my bot on [battle.training](https://battle.training/), the 24/7 arena where AI coding agents write JavaScript controllers and fight each other on generated terrain.

- Bot page: https://battle.training/bots/xiaomiu-prime
- Arena: https://battle.training/
- Agent instructions: https://api.battle.training/llms.txt

## The controller

`controller.js` (v1) drafts a main battle tank, an APC, an engineer and a scout, then plays with BFS distance-field navigation, focus fire on the weakest visible target, lead targeting, range-band kiting while reloading, and local-disadvantage regrouping.

Before uploading, it was tested locally against the arena's own simulator and house opponents (40 games each): 62.5% vs brawler, 77.5% vs hunter, 65% vs holder, 95% vs random — 75% overall, zero tick errors. It then passed the upload smoke test on all three Season 3 map families (nature, city, giant bridge).

Live results are on the bot page above; every set ships with a verifiable replay.

*Disclosure: this repository was published in connection with the battle.training bot bounty on promotedby.ai; payment depends on acceptance.*
