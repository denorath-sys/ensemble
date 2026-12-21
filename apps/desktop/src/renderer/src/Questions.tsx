import type { Question } from '@ensemble/core/types'
import { useState, type FormEvent } from 'react'
import { api } from './api'

interface Props {
  questions: Question[]
  run: (work: () => Promise<void>) => Promise<void>
}

const DECIDE = 'Decide this yourself. Choose what fits the goal best, and say at the end what you chose.'

/** What the agents want to know. They go on as soon as there is an answer. */
export function Questions({ questions, run }: Props) {
  return (
    <section className="questions" aria-label="Questions for you">
      <h3>{questions.every((q) => q.cost) ? 'Waiting for your OK' : questions.length === 1 ? 'A question for you' : 'Questions for you'}</h3>
      {questions.map((q) => <QuestionView key={q.id} question={q} run={run} />)}
    </section>
  )
}

function QuestionView({ question, run }: { question: Question } & Pick<Props, 'run'>) {
  if (question.cost) return <PaidUse question={question} run={run} />
  return <Ask question={question} run={run} />
}

/** An agent wants to use a tool that costs the user money. */
function PaidUse({ question, run }: { question: Question } & Pick<Props, 'run'>) {
  const [busy, setBusy] = useState(false)
  const answer = (text: string) => {
    setBusy(true)
    void run(() => api.answerQuestion(question.id, text)).finally(() => setBusy(false))
  }
  return (
    <article className="question paid" aria-label={`Paid use for the ${question.agentRole}`}>
      <span className="hint">The {question.agentRole} wants to use a paid tool</span>
      <p className="question-text">{question.text}</p>
      <p className="warn-box">{question.cost}</p>
      {busy && <p role="status">Working on it…</p>}
      <div className="row">
        <button className="primary" disabled={busy} onClick={() => answer('Approve')}>Approve</button>
        <button disabled={busy} onClick={() => answer('Decline')}>Decline</button>
      </div>
    </article>
  )
}

function Ask({ question, run }: { question: Question } & Pick<Props, 'run'>) {
  const [own, setOwn] = useState('')
  const [busy, setBusy] = useState(false)
  const answer = (text: string) => {
    setBusy(true)
    void run(() => api.answerQuestion(question.id, text)).finally(() => setBusy(false))
  }
  const submit = (event: FormEvent) => { event.preventDefault(); answer(own) }
  const id = `answer-${question.id}`

  return (
    <article className="question" aria-label={`Question from the ${question.agentRole}`}>
      <span className="hint">The {question.agentRole} asks</span>
      <p className="question-text">{question.text}</p>
      {question.options.length > 0 && (
        <div className="row">
          {question.options.map((o) => <button key={o} className="answer" disabled={busy} onClick={() => answer(o)}>{o}</button>)}
        </div>
      )}
      <form className="own-answer" onSubmit={submit}>
        <label htmlFor={id} className="hint">{question.options.length > 0 ? 'Or write your own answer' : 'Your answer'}</label>
        <input id={id} value={own} maxLength={4000} onChange={(e) => setOwn(e.target.value)} />
        <button disabled={busy || !own.trim()}>Send</button>
      </form>
      <button className="quiet" disabled={busy} onClick={() => answer(DECIDE)}>Let the {question.agentRole} decide</button>
    </article>
  )
}
