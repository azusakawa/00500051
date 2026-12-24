#!/usr/bin/env node
// 每日自動更新：重建 0050/0051 成分股頁面並推送至 GitHub。
// 由排程自動化於每個工作日（週一至週五）15:00 台北時間執行。
// 用法：node scripts/auto-update.js
const { execSync } = require('child_process');
const path = require('path');

const repoDir = path.join(__dirname, '..');

function run(cmd) {
  console.log('> ' + cmd);
  execSync(cmd, { cwd: repoDir, stdio: 'inherit' });
}

try {
  // 重建頁面（抓取最新 TWSE 與 etfinfo 資料，自動取近 10 日內最新交易日）
  run('node scripts/build.js');

  // 有變更才提交推送（避免空提交）
  const status = execSync('git status --porcelain', { cwd: repoDir }).toString().trim();
  if (status) {
    run('git add -A');
    run('git commit -m "每日自動更新"');
    run('git push');
    console.log('已推送更新到 GitHub');
  } else {
    console.log('資料無變更，跳過推送');
  }
  console.log('每日自動更新完成');
} catch (e) {
  console.error('更新失敗：' + (e && e.message ? e.message : e));
  process.exit(1);
}