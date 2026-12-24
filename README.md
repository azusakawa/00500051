# 0050 / 0051 成分股：每股淨值與現價

靜態頁面，自動抓取 **0050 元大臺灣50**、**0051 元大中型100** 成分股，並顯示官方每股淨值與現價。

🔗 **線上查看：https://azusakawa.github.io/00500051/**

## 設計

- **0050 與 0051 並排顯示**（窄螢幕時自動上下堆疊）
- 每個清單**最多顯示 10 檔股票**，其餘採**內部滾動**（表頭固定）
- 支援深色模式

## 資料來源與計算

| 項目 | 來源 |
|---|---|
| 成分股與權重 | [etfinfo.tw](https://www.etfinfo.tw)（解析頁面內嵌 Nuxt 資料） |
| 收盤價、股價淨值比 | [TWSE 開放資料](https://www.twse.com.tw/zh/page/trading/exchange/BWIBBU_d.html)「個股日本益比、殖利率及股價淨值比」 |
| 每股淨值 | [TWSE 開放資料](https://openapi.twse.com.tw/)「上市公司資產負債表」（t187ap07_L_*）之「每股參考淨值」，為官方公布數值（最新已申報財報期，目前為 115 年第 3 季），非推算 |

## 更新資料

```bash
node scripts/build.js
git add -A
git commit -m "更新成分股資料"
git push
```

`scripts/build.js` 會自動取近 10 日內最新且有資料的 TWSE 交易日，重新產生 `index.html`。

## 自動更新

已設定排程自動化（OpenCode automation），**每個工作日（週一至週五）下午 3:00（台北時間）** 自動執行 `scripts/auto-update.js`：重建頁面 → `git add` → `git commit` → `git push`。推送後 GitHub Pages 約 1 分鐘內自動更新。

頁面標題下方會顯示「資料日期」與「更新時間」（台北時間）。