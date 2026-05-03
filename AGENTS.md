We going to build an extention for [panda-agent](/Users/patrikmojzis/Projects/panda-agent) called panda-live or "live" for short.

---
# Context

Live = a temporary shared-context mode between a human and an agent.
Purpose: when you turn Live on, the agent gets lightweight awareness of what’s happening right now — a meeting, screen work, a room, TV, cooking, debugging — so it can understand follow-up questions without you re-explaining everything.
It is not “meeting recording” only. Meeting is just one use case. The broader idea is: ambient context on demand.
Core promise: I was there enough to understand what you mean later.

Examples:

• “what did he mean by that?” after a call
• “continue from what I’m doing on screen”
• “watch this with me”
• “notice if something important/error-ish happens”
• “summarize the last 20 minutes”

Meeting Live flow, product-level:
1. User clicks Start Live before/during meeting.

Agent enters “I’m present” mode and starts collecting lightweight context: audio/transcript, maybe screen/app context if allowed.

2. During meeting, agent stays mostly quiet.

It builds running understanding: who said what, decisions, questions, objections, TODOs, names, numbers, links, emotional/context signals.

3. User can ask mid-meeting:

• “what did Martin ask earlier?”
• “summarize where we are”
• “what should I answer?”
• “did we already decide pricing?”

4. After meeting, agent produces useful output:

• short summary
• decisions
• action items with owners
• risks/open questions
• follow-up draft
• CRM/project notes if user approves

5. Later, context remains queryable:

User: “what was that thing from the morning call?”
Agent: “You mean the X concern from Peter — he wanted Y before Friday.”

Panda: Key UX: not a recording app first. Recording/transcription is just input. The actual feature is: the agent attended with you and can help during/after without you retelling the meeting.

----

# Product/architecture level

Live meeting pipeline

User starts Live → browser/app records audio → audio is split into small chunks → chunks get uploaded/transcribed → transcript events are sent to Panda gateway → agent builds running meeting context.

Why chunking:

• avoids one huge upload at the end
• gives near-real-time awareness
• survives bad network / browser crashes better
• lets agent answer mid-meeting
• easier retry: resend chunk 17, not entire meeting

Panda-agent should receive mostly text/events, not raw audio by default. Raw audio can be optional/debug/retention-controlled. Keeps privacy cleaner and cost lower. (it will be handled via Gateway - feature soon implemented)

---

# Gateway
(not yet implemented)

 It has client_id + client_secret stored on the Live backend, never in browser.
 POST /oauth/token
   with client credentials.
   Gateway returns short-lived access token, e.g. 15–60 min.
