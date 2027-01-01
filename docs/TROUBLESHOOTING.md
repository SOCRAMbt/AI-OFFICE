# Troubleshooting

The office refuses things on purpose. Each refusal below is copied exactly
from the code (`fail(...)` under `packages/ai-office-host-*/src`); parts in
`<angle brackets>` are filled in with the card, agent, or state involved.
For each message: why it happens, and what to do.

## `AI-OFFICE hooks are not running, so the caller cannot be identified. Enable the plugin hooks (/hooks) and retry.`

**Why:** identity comes from the host hooks, not from what an agent claims.
If the hooks did not run, the office cannot tell who is calling and fails
closed instead of trusting the caller. On Antigravity the same refusal
reads `Enable the plugin hooks and retry.` (without `(/hooks)`).

**What to do:** enable the AI-OFFICE plugin hooks in your host (in Claude
Code, run `/hooks` and approve the AI-OFFICE handlers), then retry. If the
hooks were just installed, start a new session first.

## `Join first: call oficina_join with the ticket in your prompt.`

**Why:** a subagent tried to use an office tool before joining the run, so
it has no seat, card, or identity in the office yet.

**What to do:** call `oficina_join` with the ticket from your prompt, then
pass the `agentId` it returns to the other office tools.

## `The coordinator does not join; only subagents do.`

**Why:** the main (coordinator) session called `oficina_join`. Joining is
how a subagent takes a seat; the coordinator already runs the office.

**What to do:** from the coordinator session, plan and dispatch instead
(`oficina_plan`, `oficina_dispatch`, `oficina_call`). Only subagents join,
each with its own ticket.

## `The coordinator cannot review: the verdict must come from an independent agent. Use oficina_call with purpose="review".`

**Why:** the coordinator tried to record a review verdict itself. A review
only counts when it comes from an agent other than the card's author and
the coordinator.

**What to do:** call `oficina_call` with `purpose="review"` so a separate
reviewer agent is seated and records the verdict.

## `Unknown card: <cardId>`

**Why:** the card id passed to the tool does not exist in the current run
— a typo, a card from an earlier run, or a card that was never planned.

**What to do:** check the board (`oficina_board` / `oficina_status`) for
the real card ids in this run and retry with one of those.

## `<cardId> is <state>; only a submitted card is reviewed.`

**Why:** a review was requested for a card that has not been submitted
yet — for example it is still being worked on. Only a card in the
`review` state can be reviewed.

**What to do:** let the card's owner finish and submit it first
(`oficina_submit` with evidence), then request the review again.

## `purpose="<purpose>" needs an agentId.`

**Why:** `oficina_call` was used for a purpose that acts on behalf of a
specific agent (such as rework), but no `agentId` was given.

**What to do:** pass the `agentId` of the agent who should do the work.
For `purpose="review"` no `agentId` is needed: an independent reviewer is
seated for you.

## `Unknown agent: <agentId>. Roster: <agent ids>`

**Why:** the `agentId` is not on the run's roster — a typo, an agent from
another run, or the coordinator, which cannot be called as a worker.

**What to do:** pick one of the agent ids listed after `Roster:` in the
message itself, or dispatch a new agent first.

## `<cardId> belongs to <owner>.`

**Why:** rework was requested from an agent who does not own the card.
Only the card's owner reworks it, so responsibility stays with one agent.

**What to do:** send the rework to the owner named in the message, or
reassign the card before asking someone else to change it.

## `[OFICINA] this session has no run here yet: call oficina_plan and it gets its own. Only to adopt the open run of a closed session: oficina_stop action="halt", then action="takeover".`

**Why:** this coordinator session has not started a run in this project
yet, and each session coordinates its own run instead of silently taking
over another session's.

**What to do:** call `oficina_plan` to start this session's run. Only if
you really mean to adopt the open run of a session that has closed, use
`oficina_stop` with `action="halt"`, then `action="takeover"`.
