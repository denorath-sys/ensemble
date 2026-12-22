// Makes the demo video and the README's GIF from a recording: titles, captions, ffmpeg.
// node apps/desktop/e2e/showcase/video.mjs <folder with the frames> <output folder> [tr]
// With `tr` the captions are Turkish, and only the video is made (ensemble-demo-tr.mp4).
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const [frameDir, out] = process.argv.slice(2, 4).map((p) => resolve(p))
const lang = process.argv[4] ?? 'en'
mkdirSync(out, { recursive: true })
const root = fileURLToPath(new URL('../../../../', import.meta.url))
const { frames, scenes } = JSON.parse(readFileSync(join(frameDir, 'timeline.json'), 'utf8'))
const start = scenes[0].at
const at = (name) => scenes.find((s) => s.name === name).at - start
const TEXTS = {
  en: {
    file: 'ensemble-demo.mp4',
    title: 'Your AI agents, working as one team.',
    last: 'Free and open source',
    note: 'Real app, demo answers. Waiting time shortened.',
    captions: [
      'Say what you want, in one sentence',
      'The manager splits up the work',
      'Codex and OpenCode work at the same time',
      'The manager checks the result',
      'And tells you what is ready, and what is not',
      'Or ask several models at once, and compare',
      'With the plans you already pay for'
    ]
  },
  tr: {
    file: 'ensemble-demo-tr.mp4',
    title: 'Yapay zekâ ajanlarınız tek bir ekip.',
    last: 'Ücretsiz ve açık kaynak',
    note: 'Gerçek uygulama, örnek cevaplar. Bekleme süreleri kısaltıldı.',
    captions: [
      'Ne istediğinizi tek cümleyle yazın',
      'Yönetici işi paylaştırır',
      'Codex ve OpenCode aynı anda çalışır',
      'Yönetici sonucu kontrol eder',
      'Neyin hazır, neyin eksik olduğunu söyler',
      'Ya da birkaç modele aynı anda sorup karşılaştırın',
      'Zaten ödediğiniz aboneliklerle'
    ]
  }
}
const T = TEXTS[lang]
if (!T) throw new Error(`No captions for "${lang}"`)
const SCENES = ['ask', 'split', 'work', 'check', 'done', 'compare', 'plans', 'end']
const CAPTIONS = T.captions.map((text, i) => [SCENES[i], SCENES[i + 1], text])
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' })

// Pictures: the background, one per caption, and the first and last screen.
const art = `data:image/png;base64,${readFileSync(join(root, 'docs/images/src/concept-raw.png')).toString('base64')}`
const icon = `data:image/svg+xml;base64,${Buffer.from(readFileSync(join(root, 'apps/desktop/build/icon.svg'), 'utf8').replace('viewBox="0 0 1024 1024"', 'viewBox="100 100 824 824"')).toString('base64')}`
const css = `body{margin:0;width:1920px;height:1080px;font-family:-apple-system,'Helvetica Neue',sans-serif;color:#eef6f2;overflow:hidden;position:relative}
  .card{position:absolute;inset:0;background:linear-gradient(90deg,rgba(3,8,6,.8),rgba(3,8,6,.3) 42%,rgba(3,8,6,0) 62%),#050b09 url(${art}) center/cover}
  .t{position:absolute;left:130px;top:50%;transform:translateY(-50%)}.t img{width:180px;display:block;margin-bottom:44px}
  h1{margin:0;font-size:140px;letter-spacing:-3px;line-height:1}.a{margin-top:30px;font-size:48px;font-weight:600}.b{margin-top:20px;font-size:33px;color:#a9bdb4;line-height:1.45}
  .cap{position:absolute;left:0;right:0;top:976px;height:80px;display:flex;align-items:center;justify-content:center;font-size:42px;font-weight:600}
  .note{position:absolute;right:28px;bottom:14px;font-size:17px;color:#6f857b}`
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
const draw = async (name, body) => {
  await page.setContent(`<meta charset="utf-8"><html lang="${lang}"><style>${css}</style>${body}`)
  await page.screenshot({ path: join(out, `${name}.png`), omitBackground: true })
}
await draw('title', `<div class=card></div><div class=t><img src="${icon}"><h1>Ensemble</h1><div class=a>${T.title}</div></div>`)
await draw('last', `<div class=card></div><div class=t><img src="${icon}"><h1>Ensemble</h1><div class=a>${T.last}</div><div class=b>Mac · Windows · Linux<br>github.com/denorath-sys/ensemble</div></div>`)
await draw('back', `<div style="position:absolute;inset:0;background:radial-gradient(circle at 50% 40%,#17352c,#07100d 75%)"></div><div class=note>${T.note}</div>`)
for (const [i, [, , text]] of CAPTIONS.entries()) await draw(`cap${i}`, `<div class=cap>${text}</div>`)
await browser.close()

// Each frame stays until the next one came.
const end = at('end')
const list = frames.map((f, i) => ({ ...f, t: Math.max(0, f.at - start), next: (frames[i + 1]?.at ?? start + end) - start })).filter((f) => f.next > 0)
writeFileSync(join(out, 'frames.txt'), list.map((f) => `file '${join(frameDir, f.file)}'\nduration ${Math.max(0.001, f.next - f.t).toFixed(4)}`).join('\n') + `\nfile '${join(frameDir, list.at(-1).file)}'\n`)
const captionInputs = CAPTIONS.flatMap((_, i) => ['-loop', '1', '-t', String(end), '-i', join(out, `cap${i}.png`)])
let chain = `[0:v]fps=30,format=yuv420p[app];[1:v][app]overlay=252:44:shortest=0[v0]`
CAPTIONS.forEach(([from, to], i) => { chain += `;[v${i}][${i + 2}:v]overlay=0:0:enable='between(t,${at(from).toFixed(2)},${(at(to) - 0.05).toFixed(2)})'[v${i + 1}]` })
const last = CAPTIONS.length + 2
chain += `;[v${CAPTIONS.length}]trim=0:${end},setpts=PTS-STARTPTS,fps=30,format=yuv420p,fade=in:0:10[main]`
chain += `;[${last}:v]fps=30,format=yuv420p,fade=out:65:10[first];[${last + 1}:v]fps=30,format=yuv420p,fade=in:0:12[final]`
chain += ';[first][main][final]concat=n=3:v=1:a=0[out]'
ffmpeg('-f', 'concat', '-safe', '0', '-i', join(out, 'frames.txt'), '-loop', '1', '-t', String(end), '-i', join(out, 'back.png'), ...captionInputs,
  '-loop', '1', '-t', '2.5', '-i', join(out, 'title.png'), '-loop', '1', '-t', '4', '-i', join(out, 'last.png'),
  '-filter_complex', chain, '-map', '[out]', '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-movflags', '+faststart', join(out, T.file))

// The GIF: from the end of the typing to the checked result.
if (lang === 'en') {
  const from = 2.5 + at('split') - 2
  ffmpeg('-ss', String(from), '-t', String(at('done') - at('split') + 5), '-i', join(out, T.file),
    '-vf', 'fps=8,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', join(out, 'demo.gif'))
}
