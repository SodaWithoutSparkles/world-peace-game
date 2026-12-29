# 天下太平 (World Peace)

Play Now: [網頁版 | Web](https://world-peace-game.pages.dev/)

經典雙人紙筆對戰遊戲的網頁版。純前端點對點連線，不用伺服器，也不用登入，打開連結就能和朋友開戰。

## 遊戲玩法

- 雙方透過**包剪揼**決定每回合的行動權，平手則雙方跳過並進入下一回合。
- 頭四次勝出必須先寫字築城，依序由左至右、上排寫「**天下**」，下排寫「**太平**」，每字增加 1 點城防值。
- 寫完四字後，每次勝出可以選擇：
  - **建造**：在 6 個空位之一畫上大砲、炸彈、城牆或盾牌。
  - **升級**：將場上物件提升一級（最高 3 級）。
  - **攻擊**：使用大砲（可重複使用）或炸彈（一次性，餘力會波及下一個目標與城堡）。
- 對方場上還有城牆或盾牌時，必須先擊破防具才能直接攻擊城堡。把對手城防值打到 0 就贏了！（對方一字未寫時，擊中一次即勝。）
- **出拳倒數**：當其中一方已出拳後，另一方有 **60 秒** 選擇，超時將自動放棄該回合。
- **斷線倒數**：對局途中連線中斷時，畫面會顯示 **30 秒** 重連倒數。

## 功能特色

- **純 SVG 手繪筆觸**：零 `<canvas>`、無自由繪圖輸入，可透過選單調整「手震筆觸」。
- **公平防作弊**：包剪揼使用 SHA-256 承諾-揭示（commit-reveal）機制。
- **P2P 連線與自動備援**：優先嘗試 WebRTC 直連（Trystero），逾時自動切換至 AES-256-GCM 加密的 MQTT (WSS)。
- **連結與 QR 碼邀請**：房間密鑰只放在 URL hash（`#room=...&k=...`），不會傳給伺服器。
- **多語言支援**：繁體中文、简体中文、English。
- **離線練習**：可與電腦對戰，提供簡單、中等、困難三種難度，無需連線。

## 本地開發

需求：Node.js 22+（`npm test` 使用 `--experimental-strip-types`）。

```bash
npm install
npm run dev      # 啟動開發伺服器
npm run host     # 區域網路測試（vite --host）
npm test         # 執行規則、加密、同步與介面檢查
npm run build    # TypeScript 檢查與 Vite 打包（輸出至 dist/）
```

## 部署至 Cloudflare Pages

- **Framework preset**：`Vite`（或 `None`）
- **Build command**：`npm run build`
- **Build output directory**：`dist`
- 若建置環境的 Node 版本較舊，可加上環境變數 `NODE_VERSION=22`。

## 授權

本專案採用 [GNU AGPL-3.0](LICENSE) 授權。

---

## English

A browser-based, two-player pen-and-paper duel with peer-to-peer multiplayer — no backend, no accounts.

### How to play

- Win **rock, paper, scissors** to take one action per round (ties skip actions).
- Your first four wins build your castle by writing **天下** across the top row and **太平** below (+1 HP per character).
- Once your castle is complete, each win lets you **build** (up to 6 slots: cannon, bomb, wall, shield), **upgrade** (up to Lv.3), or **attack**.
- Active walls and shields must be broken before targeting the rival castle. Reduce the rival castle to 0 HP to win (one direct hit wins if no character is built yet).
- **Timers**: once one player commits in RPS, the other has **60s** before forfeiting the round. Mid-match disconnects show a **30s** countdown.

### Features

- Procedural SVG pen-and-paper visuals with adjustable wobble (no `<canvas>`).
- SHA-256 commit-reveal RPS.
- WebRTC P2P (Trystero) with automatic fallback to AES-256-GCM encrypted MQTT (WSS).
- Shareable invite URL & QR code with room secret stored only in the URL hash (`#room=...&k=...`).
- Traditional Chinese, Simplified Chinese, and English.
- Offline practice against a bot with three difficulty levels (easy, medium, hard).

### Development

```bash
npm install
npm run dev
npm test
npm run build
```

### Cloudflare Pages

- **Build command**: `npm run build`
- **Build output directory**: `dist`

### Attribution & License

Licensed under [GNU AGPL-3.0](LICENSE).

© 2026 [SodaWithoutSparkles](https://github.com/SodaWithoutSparkles) · [Repository](https://github.com/SodaWithoutSparkles/world-peace-game)
