const { chromium } = require(process.cwd() + '/node_modules/playwright-core')
const { readFileSync } = require('node:fs')
;(async () => {
  const b = await chromium.launch({ channel: 'chrome' })
  const art = 'data:image/png;base64,' + readFileSync('docs/images/src/concept-raw.png').toString('base64')
  const icon = 'data:image/svg+xml;base64,' + Buffer.from(readFileSync('apps/desktop/build/icon.svg', 'utf8').replace('viewBox="0 0 1024 1024"', 'viewBox="100 100 824 824"')).toString('base64')
  for (const [name, h, round] of [['hero', 600, 28], ['social-preview', 640, 0]]) {
    const p = await b.newPage({ viewport: { width: 1280, height: h }, deviceScaleFactor: 1 })
    await p.setContent(`<style>
      body{margin:0;background:transparent}
      .h{position:relative;width:1280px;height:${h}px;border-radius:${round}px;overflow:hidden;background:#050b09 url(${art}) center/cover;font-family:-apple-system,'Helvetica Neue',sans-serif;color:#eef6f2}
      .h::before{content:'';position:absolute;inset:0;background:linear-gradient(90deg,rgba(3,8,6,.78) 0%,rgba(3,8,6,.35) 38%,rgba(3,8,6,0) 60%)}
      .t{position:absolute;left:84px;top:50%;transform:translateY(-50%)}
      .t img{width:132px;height:132px;display:block;margin-bottom:30px;filter:drop-shadow(0 10px 30px rgba(0,0,0,.45))}
      h1{margin:0;font-size:92px;font-weight:700;letter-spacing:-2px;line-height:1}
      .a{margin-top:20px;font-size:31px;font-weight:500}
      .b{margin-top:12px;font-size:22px;color:#a9bdb4;max-width:540px;line-height:1.4}
    </style><div class=h><div class=t><img src="${icon}"><h1>Ensemble</h1><div class=a>Your AI agents, working as one team.</div><div class=b>Run the coding agents you already pay for, together, from one desktop app.</div></div></div>`)
    await p.waitForTimeout(300)
    await p.locator('.h').screenshot({ path: `docs/images/${name}.png`, omitBackground: true })
  }
  await b.close()
})()
