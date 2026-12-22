import { useEffect, useState } from 'react'
import { api } from './api'

type Theme = 'system' | 'light' | 'dark'
const KEY = 'ensemble.theme'

const read = (): Theme => {
  const saved = localStorage.getItem(KEY)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}
const apply = (theme: Theme) => {
  if (theme === 'system') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = theme
}

/** Applies the saved look once, when the window opens. */
export function useTheme(): void {
  useEffect(() => apply(read()), [])
}

export function SettingsPage() {
  const [notify, setNotify] = useState<boolean | null>(null)
  useEffect(() => { void api.getNotify().then(setNotify) }, [])
  const [theme, setTheme] = useState<Theme>(read)
  const choose = (next: Theme) => {
    setTheme(next)
    if (next === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, next)
    apply(next)
  }
  return (
    <section className="page">
      <div className="col">
        <h1>Settings</h1>
        <fieldset className="approval">
          <legend>Look</legend>
          <div className="options">
            {([['system', 'Like the computer', 'Light or dark, as your system is set.'], ['light', 'Light', ''], ['dark', 'Dark', '']] as const).map(([value, label, hint]) => (
              <label key={value} className="option">
                <input type="radio" name="theme" checked={theme === value} onChange={() => choose(value)} />
                <span className="option-label">{label}</span>
                {hint && <span className="hint">{hint}</span>}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="settings">
          <h2>Notifications</h2>
          <label className="checkbox">
            <input type="checkbox" checked={notify ?? true} disabled={notify === null}
              onChange={(e) => { setNotify(e.target.checked); void api.setNotify(e.target.checked) }} />
            Tell me when work is done or an agent has a question
          </label>
          <p className="hint">Only while you are using another app. Your computer may ask once whether Ensemble may send notifications.</p>
        </div>
        <div className="settings">
          <h2>About Ensemble</h2>
          <p>Ensemble runs the AI apps you already use as one team, with your own plans. It never sees your passwords.</p>
          <p className="hint">Free software under the GNU General Public License, version 3.</p>
          <button className="quiet link" onClick={() => void api.openLink('https://www.gnu.org/licenses/gpl-3.0.html')}>Read the license</button>
        </div>
      </div>
    </section>
  )
}
