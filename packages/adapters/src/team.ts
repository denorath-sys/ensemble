import { text, type Json } from './json'

/** The name agents know the team's tool server by. */
export const TEAM = 'ensemble'
/** Where a program finds its key to the team server. Not on the command line, which other programs can read. */
export const TEAM_TOKEN = 'ENSEMBLE_TOKEN'

/** A short line for the agent's card. The text itself is shown with the team's messages. */
export function describeTeamTool(tool: string, input: Json): string {
  const to = text(input.to) ?? 'the team'
  switch (tool) {
    case 'post_message': return `Writing to ${to}`
    case 'read_messages': return 'Reading messages'
    case 'list_tasks': return 'Looking at the team’s tasks'
    case 'hand_off_task': return `Handing a task to ${to}`
    case 'ask_user': return 'Asking you something'
    default: return 'Using the team’s tools'
  }
}
