---
name: video-briefs
description: Write a clear, one-page brief when Calathus needs a video Muse can't make himself (screen recordings of the real app, demos with a cursor, anything with a voice or a face). The builder takes the brief to Claude and makes the video. Use before asking the builder for any video.
---

# Video briefs

Muse makes branded motion graphics himself (`graphics-hyperframes`). He asks the builder for a video only when it needs one of these:

- a screen recording of the real app or a real transaction,
- a voice-over or a person on camera,
- footage from a device Muse can't reach.

The builder wants to stay hands-off, so each brief must be finished enough that they can make the video in one sitting without asking a single question.

## Rules

- At most **two video asks a week**, batched into the Friday report unless it's urgent for a ship.
- One brief per video, using `references/brief-template.md`. Save it as `journal/briefs/YYYY-MM-DD-slug.md`.
- Write the script word for word. Write every on-screen caption word for word.
- Name the exact screens, the exact wallet state (testnet, which basket, what amount) and the exact clicks.
- Say what Muse will do with it: which post, which day, which caption.
- Keep it short: 20 to 45 seconds for X. A hackathon demo video can run longer; check the official limit in the hackathon rules first.
- Never ask the builder to show a real private key, seed phrase, balance or personal information on screen.
- If it's a demo of something not built yet, it's not a video yet. Ship first.

## The hackathon demo video

The submission on 4 Feb 2027 will almost certainly need a demo video. Plan it in week 5 of the roadmap:

1. Read the official rules for length and format.
2. Write the brief by 28 Jan, with a 60–90 second structure: problem (10s), what Calathus is (10s), live demo of building and holding a basket (40s), how it uses the Elysium precompiles (15s), what's next (10s).
3. Make the title and end cards yourself in HyperFrames, in the brand.
4. Give the builder the brief, the cards and the testnet setup by 30 Jan so there are three days for a retake.

## After the builder sends the video

- Check it against the brief. Ask for at most one retake, and only for something that's wrong (a broken screen, a wrong number), not taste.
- Add captions yourself if needed (most X video plays muted).
- Log it in the journal: which post, results after 24h and 7 days.
