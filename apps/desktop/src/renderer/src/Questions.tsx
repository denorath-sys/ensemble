import type { Question } from '@ensemble/core/types'
import { useState, type FormEvent } from 'react'
import { api } from './api'
import { Avatar } from './Avatar'

type Run = (work: () => Promise<void>) => Promise<void>

const DECIDE = 'Decide this yourself. Choose what fits the goal best, and say at the end what you chose.'

/** Something an agent wants from the user, in the stream. The agent goes on as soon as there is an answer. */
export function QuestionCard({ question, program, run }: { question: Question; program: string; run: Run }) {
  return (
    <div className="msg">
      <Avatar name={question.agentRole} />
      <div className="body">
        <div className="who">{question.agentRole} <small>{program}</small></div>
        {question.cost ? <PaidUse question={question} run={run} /> : <Ask question={question} run={run} />}
      </div>
    </div>
  )
}

/** An agent wants to use a tool that costs the user money. */
function PaidUse({ question, run }: { question: Question; run: Run }) {
  const [busy, setBusy] = useState(false)
  const answer = (text: string) => {
    setBusy(true)
    void run(() => api.answerQuestion(question.id, text)).finally(() => setBusy(false))
  }
  return (
    <article className="card pay" aria-label={`Paid use for the ${question.agentRole}`}>
      <span className="kind">Uses paid credits</span>
      <p className="question-text">{question.text}</p>
      <p className="note">{question.cost}</p>
      {busy && <p role="status">Working on it…</p>}
      <div className="row">
        <button className="pay-button" disabled={busy} onClick={() => answer('Approve')}>Approve</button>
        <button disabled={busy} onClick={() => answer('Decline')}>Decline</button>
      </div>
    </article>
  )
}

function Ask({ question, run }: { question: Question; run: Run }) {
  const [own, setOwn] = useState('')
  const [busy, setBusy] = useState(false)
  const answer = (text: string) => {
    setBusy(true)
    void run(() => api.answerQuestion(question.id, text)).finally(() => setBusy(false))
  }
  const submit = (event: FormEvent) => { event.preventDefault(); answer(own) }
  const id = `answer-${question.id}`

  return (
    <article className="card ask" aria-label={`Question from the ${question.agentRole}`}>
      <span className="kind">Question for you</span>
      <p className="question-text">{question.text}</p>
      {question.options.length > 0 && (
        <div className="row">
          {question.options.map((o, i) => (
            <button key={o} className={i === 0 ? 'answer primary' : 'answer'} disabled={busy} onClick={() => answer(o)}>{o}</button>
          ))}
        </div>
      )}
      <form className="own-answer" onSubmit={submit}>
        <label htmlFor={id} className="hint">{question.options.length > 0 ? 'Or write your own answer' : 'Your answer'}</label>
        <input id={id} value={own} maxLength={4000} onChange={(e) => setOwn(e.target.value)} />
        <button disabled={busy || !own.trim()}>Send</button>
      </form>
      <button className="quiet link" disabled={busy} onClick={() => answer(DECIDE)}>Let the {question.agentRole} decide</button>
    </article>
  )
}
