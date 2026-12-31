---
id: reply-comments
name: Highlight & comment
version: 0.1.0
market: true
author: Loam community
api: 0
kind: [extension]
description: Highlight passages in any chat message and add notes straight into your reply draft.
places: [composer.tool, app.overlay]
touches:
  network: []
  record: none
  memory: none
---

Read a long reply without losing your thoughts along the way. Highlight any passage in a chat message to add a comment, and each note builds one editable Markdown reply in the composer.

1. Select text inside any message in a chat.
2. Tap **Comment** (above the selection on desktop, or above the message box on a phone).
3. Write your point and tap **Add to reply**. Your passage stays highlighted while you keep reading, and you can review, jump to, or remove notes above the message box before sending.

Nothing leaves this browser until you send the message yourself. Turn this plugin off in **Settings › Plugins** to go back to Loam's plain selection.

---

## Technical details

The extension listens to browser text selection inside chat messages (`main` and `side` panels). It draws highlights with the CSS Custom Highlight API (`CSS.highlights`), and appends Markdown quote-and-note blocks to the active panel's draft (`host.draft`, `host.saveDraft()`). When a note block is removed or the draft clears, `sessionStorage` drops that thread's highlight metadata automatically.
