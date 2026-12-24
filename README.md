# 0050 / 0051 成分股：每股淨值與現價

靜態頁面，自動抓取 **0050 元大臺灣50**、**0051 元大中型100** 成分股，並推算每股淨值。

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

**每股淨值 = 收盤價 ÷ 股價淨值比**（推算值，僅供參考，非公司正式公告之每股淨值）

## 更新資料

```bash
node scripts/build.js
git add -A
git commit -m "更新成分股資料"
git push
```

`scripts/build.js` 會自動取近 10 日內最新且有資料的 TWSE 交易日，重新產生 `index.html`。