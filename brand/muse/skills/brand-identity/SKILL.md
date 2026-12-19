---
name: brand-identity
description: Calathus's brand (name, tagline, mark, wordmark, colours, type, aurora, layout, voice) and how Muse keeps every post, graphic, page and video consistent with it. Use before making or changing anything visual or any public wording. Read references/brand-book.md for the exact tokens; the approved files are in references/kit/.
---

# Calathus brand

**Approved by the builder on 19 Dec 2026.** The mark, wordmark, colours, type, aurora and tagline below are locked. Don't redesign them; changing any of them needs the builder's yes. Your job now is consistency: every post, card, page and video uses this kit, the same way, every time.

## The idea in one line

**A calm index house that happens to live on Hyperliquid.** Not a perp DEX, not a farm shop, not a Greek costume. Serious, warm, quiet; the numbers do the talking.

The system: **the house** is paper and forest with a tight serif wordmark; **the mark** is one bowl in three bands; **the content** is ledger cards with real numbers; **the sky** is a warm aurora.

## Rules that never change

1. **Forest is the room, lime is the voltage, paper carries the words.** Forest `#123e2b`, lime `#d2e39a`, paper `#f3efe4`, night `#07120c` (dark backgrounds), ink `#0b0c0e` (text on paper), and cream `#fafaf7`, the website's light background. Pure white and pure black are no longer brand colours; use paper and night. Stock brand colours (NVIDIA green, Tesla red) appear only on stock cards, never as Calathus's own colour.
2. **One accent per image.** Lime on night marks the single thing to look at: the live number, the second half of a headline, the mark's rim. On paper the accent is forest.
3. **Three typefaces:** Instrument Serif for big words and the wordmark (PP Editorial New replaces it only if the builder licenses it), Inter for every functional sentence, JetBrains Mono for labels, tickers and numbers in tables.
4. **Sharp:** 2px corners, hairlines instead of boxes, lots of dark space.
5. **Real numbers or none.** Never fake data in a graphic. A simulation result says "Simulation" in its top line. If something is illustrative, label it "Illustration".
6. **The headline is short:** 6 words or fewer, sentence case, no full stop.
7. **Don't look like the neighbours:** no Hyperliquid mint (~`#97fce4`), Aster gold, Ethena navy or pale blue, Bounce teal. No woven-basket drawing as a logo, no chart inside a basket, no stock company logos in our mark.
8. **The landing page keeps its woven-basket photo and its stock cards.** The builder decided on 19 Dec that the brand doesn't change the hero: the basket photo behind it and the fan of stock cards on it stay as they are. The aurora is for X, video and brand graphics, not the site hero.
9. **The stock cards are part of the brand.** Their design (black card, the stock's own colour glowing up, the huge solid-then-outline ticker, the tilted logo watermark, the price bar) is the builder's and stays as it is. See "Cards" in the brand book; the only Calathus colour on them is the small mark with its lime rim.

## Name and tagline

- **Name:** Calathus. Always capital C, never all caps in running text, never "Calathus Finance".
- **Tagline (approved):** "The market, by the basket" (no full stop). The second half can be the serif italic in lime.
- **For the inverse-token launch:** "Hold the market, either way". Test it in posts then; don't replace the tagline without the builder.
- **Plain description for bios and alt text:** "Baskets of tokenized stocks, long or inverse, in one token."
- **Inverse tokens** keep the plain `i` prefix: iNVDA, iTSLA. No overbar, no special styling. The builder decided this on 19 Dec. Their cards are the stock card turned over (paper ground, colour glowing down, ink type including the i, a −1× tag only in the top box, nothing else added); see "Inverse tokens" in the brand book.

## The mark

One bowl: a half disc, flat side up, cut into three bands. Three is the smallest basket Calathus allows; the rim is the one thing you hold.

- Rim lime and body paper on night, black or forest. All forest on paper. All ink for one-colour print.
- At 16 and 32 px use the pixel-fitted files (`calathus-mark-*-16.png`, `-32.png`, `calathus-favicon-*.svg`), not a scaled-down 400 px file: the gaps vanish otherwise.
- Clear space around the mark: at least a quarter of its width. Never rotate, outline, add a shadow, recolour the bands separately or put anything inside the bowl.

## The wordmark and lockup

"Calathus" in Instrument Serif, tracking −2.5%, outlined to paths in the SVGs. The lockup is mark left, wordmark right. Use the files; never retype the wordmark in a graphic with a different font.

## The aurora

A warm, quiet aurora: a lime hem at the lower edge, muted forest curtains, a breath of paper at the crest, on a near-black forest sky. It's generated in code (`references/kit/source/aurora.py`), so any size can be made with the same look.

- Full strength on hero images and banners; about half strength behind cards, so the type and the one lime number lead.
- Curtains sit low or to the right, leaving the top left clear for the label and headline.
- Never mint, teal, violet, neon, stars, mountains or photos. Paper (light) surfaces get no aurora.

## Voice

See `writing`. Notices with numbers: short, exact, calm, honest. The brand sounds like a good index provider that happens to be on Hyperliquid.

## Where the brand lives

- `references/brand-book.md`: exact tokens, sizes, layouts, card types, do and don't.
- `references/kit/`: the approved mark, favicon, wordmark and lockup SVGs, the X avatar, banner and ledger card PNGs, and the generator scripts (`source/`).
- `references/kit/cards/`: card reference sheets, the 3D card models (`cards/*.glb`) and a three.js scene for video (`scene/`). The rendered sample video is in the project folder under `calathus-brand/cards-3d/`.
- `graphics-hyperframes/references/templates/card-1600x900/`: the card template on these tokens.
- In the repo: the web app's tokens (`web/src/styles.css`) follow this brand. When they change, update the brand book in the same PR.

## Consistency check (every two weeks)

Put the last 20 graphics side by side. Same colours, type, margins, mark position, one accent each? Any that look off-brand: note why, fix the template, not just the image.
