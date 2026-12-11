// 常驻 ticker：offscreen 文档不受 service worker 休眠限制，定期唤醒 SW 的轮询循环
const TICK_MS = 20000
function tick() {
  chrome.runtime.sendMessage({ type: 'dsh-tick' }).catch?.(() => {})
}
setInterval(tick, TICK_MS)
tick()
