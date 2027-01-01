# GoTogether Serverless KataGo GPU + Gemini Coach Setup

This connects GoTogether's **Review** tab and **Ask Coach about Your Variation** button to:
1. **Modal (T4 GPU)** running **KataGo (`kata1-b18c384nbt`)** — scales to `$0` when idle, easily fits in Modal's `$30/mo` free credit.
2. **Gemini API (`gemini-2.5-flash`)** called directly from Cloudflare Workers (`worker.js`).

## 1. Deploy KataGo on Modal (~2 minutes)

```bash
pip install modal
modal setup
```

Create a shared secret token (pick any long random string — you'll pass the same value to Cloudflare):

```bash
modal secret create gotogether-katago KATAGO_API_TOKEN="<your-long-random-token>"
```

Deploy the GPU service:

```bash
modal deploy modal/katago_service.py
```

Modal will print your HTTPS endpoint URL, e.g.:
`https://<your-workspace>--gotogether-katago-katagoservice-web.modal.run`

Verify it responds:

```bash
curl https://<your-workspace>--gotogether-katago-katagoservice-web.modal.run/health
```

## 2. Add Secrets to Your Cloudflare Worker

From the repo root (`/Users/interpretations/.gemini/antigravity/scratch/gotogether`):

```bash
npx wrangler secret put KATAGO_API_URL
# paste: https://<your-workspace>--gotogether-katago-katagoservice-web.modal.run

npx wrangler secret put KATAGO_API_TOKEN
# paste: <your-long-random-token>

npx wrangler secret put GEMINI_API_KEY
# paste your Gemini API key from https://aistudio.google.com/apikey
```

*(Optional)* Override the Gemini model (defaults to `gemini-2.5-flash`):

```bash
npx wrangler secret put GEMINI_MODEL
# e.g. gemini-2.5-pro
```

## 3. Deploy GoTogether

```bash
CLOUDFLARE_API_TOKEN="<your-cloudflare-token>" npm run deploy
```

Once deployed, open the **Review** tab in GoTogether — the status badge will show **KataGo + Gemini Ready**, and you can review any OGS game ID/link or click **✨ Ask Coach** on any custom variation you play on the board!
