# Calathus: everything for Muse

Prepared 19 Dec 2026. The brand here was approved by the builder on 19 Dec. Nothing in this folder has been posted to X or pushed to the Calathus repo.

## Start here

1. `muse/README.md`: how to load Muse (guide `MUSE.md`, character `SOUL.md`, fact file `context/calathus.md`, and the skills).
2. `muse/skills/brand-identity/SKILL.md`: the brand rules. Read it before making anything visual or public.
3. `muse/skills/brand-identity/references/brand-book.md`: exact colours, type, mark, aurora, layouts, sizes, the site's stock and basket cards, inverse tokens, and the 3D cards.

## What's where

| Folder | What it holds |
|---|---|
| `muse/` | The whole Muse package: guide, character, fact file, and all skills (X posting, brand, graphics, video briefs, build and CI, roadmap, research and metrics, KOL outreach, learning loop, writing). The brand skill's `references/kit/` holds the approved files Muse uses day to day |
| `brand-kit/` | The approved brand files: the bowl mark (night, black, forest, paper; 16 and 32 px pixel-fitted), favicons, wordmark and lockup SVGs, the X avatar (400×400), banner (1500×500) and ledger card (1600×900), the aurora background, the generator scripts (`source/`), and Muse's original brand research |
| `cards-3d/` | The site's cards beyond the site: reference sheets (`reference/`), inverse token cards and table examples (`inverse/`), 3D card models (`cards/*.glb`: NVDA, MSFT, TSLA, GOOGL, SPY, iNVDA, iTSLA), face textures, a three.js / HyperFrames scene (`scene/`), the 8-second fan video (MP4) and GIF, and the scripts that made them (`source/`) |
| `brand-board/` | The brand board page (`index.html` with `img/`): open it in a browser to see the whole system on one page |
| `website/` | The website restyle, not yet in the repo: `web-restyle.patch` (apply on `main` at bb29b07 with `git apply --binary`) and a one-file preview of the restyled site (`calathus-preview-brand.html`) |

## The brand in five lines

- **Colours:** forest `#123e2b` is the room, lime `#d2e39a` the one accent, paper `#f3efe4` carries the words, night `#07120c` for dark backgrounds, ink `#0b0c0e` on paper, cream `#fafaf7` is the website's light background.
- **Type:** Instrument Serif for big words and the wordmark, Inter for function, JetBrains Mono for labels and numbers.
- **Mark:** one bowl in three bands, lime rim. **Tagline:** "The market, by the basket". For inverse tokens: "Hold the market, either way".
- **Inverse tokens:** plain `i` prefix (iNVDA); the card is the stock card turned over, paper ground, colour glowing down, black type, a −1× tag in the top box only; losses grey, never red.
- **Site:** the landing hero keeps the woven-basket photo and its fan of stock cards; the aurora is for X, video and brand graphics.

## Honest notes

- Prices on the reference cards and in the video are samples and are labelled so. Inverse values and the ledger card's numbers come from the 26-day simulation (`calathus-sim/output.txt`) and say "Simulation".
- The 3D scene and the website preview were built and checked in code but not opened in a browser when made: preview each once before relying on it. The GLB models passed the Khronos glTF validator with no errors or warnings.
- Changing the name, mark or tagline needs the builder's yes.
