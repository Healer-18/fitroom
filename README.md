# FitRoom — AI Virtual Fitting Room

**HackTheFashion Global'26 · Try-On Commerce track**

Upload a photo, pick a garment, and see yourself wearing it — powered by the
[Clothsy AI](https://clothsyai.fabricvton.com/) virtual try-on API.

Online fashion shopping is still guesswork: shoppers can't tell how a piece
will look on them, and brands absorb the cost of returns. FitRoom fixes that
with AI. A before/after slider lets you compare the original photo with the
AI try-on, fit notes guide sizing like a store assistant would, and a
lookbook saves the outfits you love so you can compare before checkout.

## How it works

1. Upload a photo (drag & drop, file picker, or the sample photo).
2. Pick a garment from the 6-item catalogue.
3. One click starts the try-on. The server uploads the photo via
   `POST /images`, starts a try-on with `POST /tryons`
   (`Idempotency-Key` + `consent: true`), then polls `GET /tryons/{id}`
   until the result image is ready — usually under a minute.

The API key lives only on the server and never reaches the browser
(Clothsy's docs require this). Garment images are uploaded once and reused
for 24 hours. Each finished try-on costs one credit; failed try-ons are
refunded automatically.

## Features

- **Three-step try-on**: photo → garment → one click
- **Before/after slider**: drag to compare the original photo with the AI result
- **Lookbook**: save favourite outfits in the browser (localStorage), compare side by side
- **Fit notes**: per-garment sizing guidance (e.g. "runs large, size down")
- **Responsible use**: try-ons run only on photos of consenting adults, never
  on photos of minors; every result is labelled as AI-generated

## Verified live try-ons

Real Clothsy API results (Dec 6, 2026, 6/6 successful, 1 credit each).
See `docs/screenshots/`:

- `tryon-live-red-sweater.jpg` — chunky knit crew-neck sweater
- `tryon-live-denim-jacket.jpg` — cropped denim jacket
- `tryon-live-trench-coat.jpg` — classic beige trench coat
- `tryon-live-leather-jacket.jpg` — faux-leather biker jacket
- `tryon-live-floral-dress.jpg` — floral midi dress
- `tryon-live-linen-shirt.jpg` — oversized white linen shirt

## Run it

```bash
cd app
cp .env.example .env   # fill in CLOTHSY_API_KEY
node server.js         # http://localhost:3000
```

No key? The app still runs in **demo mode**: the full flow works and the
result is honestly labelled as a demo preview, never presented as a real
try-on.

## Tech

- Zero-dependency Node.js (Node 18+): `server.js` (static file serving +
  `/api/tryon` proxy) + plain frontend in `public/`
- Clothsy API flow (per official docs): `POST /images` (multipart field
  `file`) → `POST /tryons` (`Idempotency-Key` + `consent: true`) →
  poll `GET /tryons/{id}` until `success` / `failed` → `resultUrl`
- Sample model photo and 6 garment product images are AI-generated (JPG)

## Deploy

```bash
# Render (free tier) — Node 18+, start command: node server.js
# Set env var CLOTHSY_API_KEY in the Render dashboard.
```

## License

MIT — see [LICENSE](LICENSE).
