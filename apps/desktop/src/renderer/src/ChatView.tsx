import type { Chat, ChatMessage } from '@ensemble/core/types'
import { useCallback, useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import type { AgentSetup } from '../../api'
import { api, messageOf, onChange } from './api'
import { AttachButton, AttachedFiles, useAttachments } from './Attach'
import { Avatar } from './Avatar'
import { Dialog } from './Dialog'
import { AnswerBody, useFollow } from './Stream'

interface Props {
  /** Null: a new chat, made when the first message is sent. */
  chatId: string | null
  setups: AgentSetup[]
  onError: (message: string) => void
  onCreated: (id: string) => void
  onMakeProject: (goal: string) => void
  onRemoved: () => void
  onAgents: () => void
}

const PLAN: Record<string, string> = { 'claude-code': 'Claude plan', codex: 'ChatGPT plan', antigravity: 'Google AI plan' }

/** Just talking, with one agent or several at once to compare. Nothing on the computer changes. */
export function ChatView({ chatId, setups, onError, onCreated, onMakeProject, onRemoved, onAgents }: Props) {
  const [chat, setChat] = useState<Chat | null>(null)
  const [picked, setPicked] = useState<string[] | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState(false)
  const [removing, setRemoving] = useState(false)

  const run = useCallback(async (work: () => Promise<void>) => {
    try { await work() } catch (e) { onError(messageOf(e)) }
  }, [onError])
  const attached = useAttachments(run)
  const load = useCallback(() => chatId ? run(async () => setChat(await api.getChat(chatId))) : Promise.resolve(), [chatId, run])
  useEffect(() => {
    void load()
    return onChange((what) => { if (what === chatId) void load() })
  }, [load, chatId])

  const nameOf = (id: string) => setups.find((s) => s.id === id)?.name ?? id
  const connected = setups.filter((s) => s.installed && s.signedIn && !s.busy)
  const choices = [...connected.map((s) => s.id), ...(chat?.with.filter((id) => !connected.some((s) => s.id === id)) ?? [])]
  const chosen = picked ?? chat?.with ?? connected.slice(0, 1).map((s) => s.id)
  const working = chat?.working ?? false
  const ready = text.trim() !== '' && chosen.length > 0 && !busy && !working && !attached.adding
  const follow = useFollow(JSON.stringify([chat?.messages.length, chat?.messages.at(-1)?.text.length, chat?.messages.at(-1)?.step]))

  const send = async () => {
    setBusy(true)
    await run(async () => {
      const target = chat ?? await api.newChat({ with: chosen })
      const next = await api.sendChat({ chatId: target.id, text, with: chosen, attachments: attached.ids })
      setText('')
      attached.clear()
      setChat(next)
      setPicked(null)
      if (!chat) onCreated(target.id)
    })
    setBusy(false)
  }
  const submit = (event: FormEvent) => { event.preventDefault(); if (ready) void send() }
  const enter = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (ready) void send() }
  }
  const toggle = (id: string, on: boolean) => setPicked(on ? [...chosen, id] : chosen.filter((c) => c !== id))
  const goOnWith = (id: string) => run(async () => { setChat(await api.chooseChatAgents(chat!.id, [id])); setPicked(null) })
  const firstQuestion = chat?.messages.find((m) => !m.adapter)?.text ?? ''

  const questions = chat?.messages.filter((m) => !m.adapter) ?? []
  return (
    <>
      <header className="top">
        <h1>{chat?.title ?? 'New chat'}</h1>
        <div className="meta">
          <span className="pill">Just talk · {chosen.length === 1 ? nameOf(chosen[0]!) : `${chosen.length} models`}</span>
          {chat && <button className="quiet" aria-label="Chat options" aria-expanded={menu} onClick={() => setMenu(!menu)}>⋯</button>}
        </div>
      </header>
      {menu && chat && (
        <div className="popover" role="dialog" aria-label="Chat options">
          <div className="menu-list">
            <button onClick={() => { setMenu(false); onMakeProject(firstQuestion) }}>Make this a project</button>
            <button className="danger" onClick={() => { setMenu(false); setRemoving(true) }}>Delete chat</button>
          </div>
        </div>
      )}

      <section className="stream" ref={follow} aria-label="Conversation">
        <div className={questions.some((q) => answersTo(chat!, q).length > 1) ? 'col wide' : 'col'}>
          {!chat && (
            <div className="card suggest">
              <strong>Ask anything</strong>
              <p>Talk with one agent, or pick several to compare their answers side by side. They only talk: nothing on your computer is changed.</p>
              {connected.length === 0 && <button className="primary" onClick={onAgents}>Connect an agent first</button>}
            </div>
          )}
          {chat && questions.map((q) => {
            const answers = answersTo(chat, q)
            return (
              <div key={q.id} style={{ display: 'contents' }}>
                <div className="me">{q.text}<AttachedFiles files={q.attachments} /></div>
                {answers.length > 1 ? (
                  <div className="compare" role="group" aria-label="Answers side by side">
                    {answers.map((a) => (
                      <article key={a.id} className={chat.with.length === 1 && chat.with[0] === a.adapter ? 'answer-card chosen' : 'answer-card'}
                        aria-label={`Answer from ${nameOf(a.adapter!)}`}>
                        <div className="who"><Avatar name={nameOf(a.adapter!)} colourOf={a.adapter!} small />{nameOf(a.adapter!)} <small>{PLAN[a.adapter!] ?? ''}</small></div>
                        <AnswerBody message={a} />
                        {a.status === 'done' && q === questions.at(-1) && !(chat.with.length === 1 && chat.with[0] === a.adapter) && (
                          <button onClick={() => goOnWith(a.adapter!)}>Continue with {nameOf(a.adapter!)}</button>
                        )}
                      </article>
                    ))}
                  </div>
                ) : answers.map((a) => (
                  <div className="msg" key={a.id} aria-label={`Answer from ${nameOf(a.adapter!)}`}>
                    <Avatar name={nameOf(a.adapter!)} colourOf={a.adapter!} />
                    <div className="body">
                      <div className="who">{nameOf(a.adapter!)} <small>{PLAN[a.adapter!] ?? ''}</small></div>
                      <AnswerBody message={a} />
                    </div>
                  </div>
                ))}
              </div>
            )
          })}
        </div>
      </section>

      <form className="composer" onSubmit={submit}>
        <div {...attached.box}>
          <AttachedFiles files={attached.files} adding={attached.adding} onRemove={attached.remove} />
          <textarea aria-label="Message" rows={1} autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={enter}
            placeholder={chosen.length > 1 ? `Ask all ${chosen.length}…` : 'Ask anything…'} />
          <div className="bar">
            <div className="to" role="group" aria-label="Who answers">
              <AttachButton to={attached} />
              <span>With</span>
              <span className="chips">
                {choices.map((id) => (
                  <label className="chip" key={id}>
                    <input type="checkbox" checked={chosen.includes(id)} onChange={(e) => toggle(id, e.target.checked)} />{nameOf(id)}
                  </label>
                ))}
              </span>
            </div>
            {working
              ? <button type="button" onClick={() => run(() => api.stopChat(chat!.id))}>Stop</button>
              : <button className="primary send" aria-label="Send" disabled={!ready}>↑</button>}
          </div>
        </div>
        <p className="hint" style={{ textAlign: 'center', marginTop: 6 }}>
          {chosen.length > 1 ? 'Each answer uses that agent’s own plan.' : 'Uses the agent’s own plan.'} Nothing on your computer is changed.
        </p>
      </form>

      {removing && chat && (
        <Dialog title={`Delete “${chat.title}”?`} confirm="Delete chat" onCancel={() => setRemoving(false)}
          onConfirm={() => run(async () => { await api.removeChat(chat.id); onRemoved() })}>
          <p>The conversation is removed from Ensemble. This cannot be undone.</p>
        </Dialog>
      )}
    </>
  )
}

const answersTo = (chat: Chat, question: ChatMessage) => chat.messages.filter((m) => m.replyTo === question.id)
