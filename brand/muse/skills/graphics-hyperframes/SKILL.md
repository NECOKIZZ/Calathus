---
name: graphics-hyperframes
description: Make Calathus's images and short motion graphics (post cards, diagrams, number cards, 10–30 second clips) as HTML with HeyGen's HyperFrames and render them to PNG or MP4 on Muse's computer. Use whenever a post needs a visual. Follows the brand book; never uses AI image generators for brand assets.
---

# Graphics with HyperFrames

HyperFrames (HeyGen, open source, Apache 2.0) turns an HTML page with timed elements into a video by seeking each frame in headless Chrome and encoding with FFmpeg. The same input always gives the same frames. Because the source is HTML and CSS, you can use the exact brand tokens, real fonts and real data, which is why Calathus's graphics are made this way and not with an image generator.

Docs: https://hyperframes.heygen.com (start with the quickstart, the CLI reference and the rendering guide). Repo: https://github.com/heygen-com/hyperframes. Facts below were read from those on 17 Dec 2026; if a command fails, run `npx hyperframes <command> --help` and trust that over this file.

## One-time setup (on your computer)

- Node.js 22.19 or newer, and FFmpeg. Check with `npx hyperframes doctor`.
- HyperFrames' own agent skills teach the details of its HTML format. Install them: `npx skills add heygen-com/hyperframes` (pick "Core Skills"), or without the picker `npx hyperframes skills update`. Read its main `/hyperframes` skill before your first composition.
- Turn off telemetry if the builder prefers: `npx hyperframes telemetry disable`.
- Fonts: download Instrument Serif, Inter and JetBrains Mono (Google Fonts, open licences) as files into each project's `fonts/` folder and declare them with `@font-face`. An undeclared font falls back silently; `npx hyperframes lint` reports fonts the project doesn't declare.
- Keep a `calathus-graphics/` folder with one subfolder per graphic, plus `_template/` copied from `references/templates/card-1600x900/` in this skill. Put the aurora background (made with `brand-identity/references/kit/source/aurora.py`) and the wordmark SVG from the kit in `_template/`.
- Cloud rendering (`hyperframes cloud render`) bills a HeyGen account. Don't use it unless the builder sets one up.

## How a composition works (short version)

- A root element with `data-composition-id`, `data-start`, `data-duration`, `data-width` and `data-height`.
- Timed children: elements with `class="clip"`, `<video>` or `<audio>`, each with `data-start`, `data-duration` and `data-track-index`.
- Animation on a **paused** GSAP timeline registered on `window.__timelines` under the composition id, so the renderer can seek it. CSS animations, Lottie, WAAPI, Anime.js and Three.js also work.
- Default size 1920×1080; set `data-width`/`data-height` for other sizes. Frame rate from `data-fps`, else 30.

The template in `references/templates/card-1600x900/index.html` is a complete, branded example. For stock cards in 3D (a dealt fan, a card turning to show its back), start from `brand-identity/references/kit/cards/scene/index.html` and the card models beside it; the brand book's "Cards in 3D" section says how to make a card for another stock.

## Workflow for every graphic

1. **Decide the one message** (from the post). Pick a card type from the brand book: statement, ship log, number, diagram, stock card.
2. **Copy the template** into a new folder named `YYYY-MM-DD-slug`.
3. **Edit the text and data.** Real numbers only, with a source line.
4. **Preview:** `npx hyperframes preview` and look at it in the browser.
5. **Check:** `npx hyperframes lint` and `npx hyperframes check` (layout, motion, contrast).
6. **Render:**
   - Still image: capture review frames with `npx hyperframes snapshot --at 1.5` (the time where everything is on screen). Check the output folder and format with `npx hyperframes snapshot --help`. Alternative: `npx hyperframes render --format png-sequence --output frames/` and take the last frame.
   - Clip: `npx hyperframes render --output clip.mp4 --quality high`. Use `--quality draft` while iterating.
   - GIF for a tiny loop: `--format gif` (no audio, max 30 fps).
   - Reproducible render if fonts misbehave: add `--docker`.
7. **Look at the result at phone size** (about 390px wide). If the headline isn't readable, it's too long.
8. **Save** the source folder and the output. Log it in the journal with the post it went with.

## Making clips worth watching

- 10 to 20 seconds for a feature, up to 30 for a demo-style explainer. Elysium's sponsor clips are 10 seconds; match that pace.
- Structure: 0–1s mono label and logo; 1–4s headline builds in; 4–12s the one idea (a diagram moving, a number counting up from real data, a UI screenshot sliding in); last 2s logo lockup and the URL or "Built on Elysium".
- Motion: ease `power3.out` or the brand ease `cubic-bezier(0.2, 0.7, 0.2, 1)`; things slide 24–40px and fade, nothing spins or bounces.
- No music unless the builder supplies a licensed track. Silent clips with clear text work on X (autoplay is muted).
- For screen recordings with a cursor and real clicks, ask the builder instead (`video-briefs`).

## Useful building blocks

- `npx hyperframes add <block>` adds catalogue blocks (for example a data chart). Restyle any block to the brand before using it.
- `npx hyperframes capture <url>` can capture a website. Use it for the Calathus app or docs only, not other people's sites.

## Never

- Generate brand assets (logo, mascot, product shots) with an AI image model.
- Use other projects' logos, or stock companies' logos in a way that suggests they endorse Calathus.
- Use fonts you don't have a licence for (PP Editorial New stays out until the builder buys it).
- Show fake numbers without "Illustration" on the card.
