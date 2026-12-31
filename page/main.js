import {
  appendCommentToDraft,
  findQuoteOccurrence,
  formatCommentBlock,
  quoteText,
  removeCommentFromDraft,
  snippetOf,
  syncNotesWithDraft,
  textContextAround,
} from './logic.js'

const STORAGE_PREFIX = 'rc-notes-v1:'
const SVGNS = 'http://www.w3.org/2000/svg'
const EXCLUDE_SELECTOR = '.tt-reply-footer, .fold-head, .tt-end, .tt-quote, .tt-branch-links, .composer, .rc-root, button, input, textarea, select, [contenteditable]'
const READABLE_SELECTOR = '.say, .user-message-body'

function svg(size, paths) {
  const el = document.createElementNS(SVGNS, 'svg')
  for (const [k, v] of Object.entries({
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  })) el.setAttribute(k, String(v))
  for (const d of paths) {
    const p = document.createElementNS(SVGNS, 'path')
    p.setAttribute('d', d)
    el.append(p)
  }
  return el
}

const commentIcon = (s = 15) => svg(s, [
  'M20 11.5c0 4-3.6 7-8 7-1.2 0-2.3-.2-3.3-.6L4 19.5l1.3-3.6C4.5 14.6 4 13.1 4 11.5c0-4 3.6-7 8-7s8 3 8 7z',
])

const closeIcon = (s = 14) => svg(s, ['M6 6l12 12', 'M18 6L6 18'])

function uiScale() {
  const scale = Number(document.documentElement?.style?.getPropertyValue?.('--ui-scale'))
  return scale >= 0.5 && scale <= 2 ? scale : 1
}

function layoutPx(px) {
  return px / uiScale()
}

function isCoarsePointer() {
  const kind = document.documentElement?.dataset?.deviceKind
  if (kind === 'phone') return true
  return Boolean(globalThis.matchMedia?.('(pointer: coarse)').matches)
}

function readableRoots(article) {
  return [...article.querySelectorAll(READABLE_SELECTOR)].filter((el) => !el.closest('.fold-body, .tt-end, .tt-quote, .tt-reply-footer'))
}

function collectTextSegments(article) {
  const segments = []
  let fullText = ''
  for (const root of readableRoots(article)) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node
    let addedRootText = false
    while ((node = walker.nextNode())) {
      const parent = node.parentElement
      if (!parent || parent.closest(EXCLUDE_SELECTOR)) continue
      const len = node.nodeValue?.length ?? 0
      if (!len) continue
      if (!addedRootText && fullText.length > 0) {
        fullText += '\n'
      }
      addedRootText = true
      const start = fullText.length
      fullText += node.nodeValue
      segments.push({ node, start, end: start + len })
    }
  }
  return { fullText, segments }
}

function rangeFromOffsets(segments, startOffset, endOffset) {
  if (startOffset < 0 || endOffset <= startOffset) return null
  let startNode = null
  let startLocal = 0
  let endNode = null
  let endLocal = 0
  for (const seg of segments) {
    if (!startNode && startOffset >= seg.start && startOffset <= seg.end) {
      startNode = seg.node
      startLocal = startOffset - seg.start
    }
    if (endOffset >= seg.start && endOffset <= seg.end) {
      endNode = seg.node
      endLocal = endOffset - seg.start
      break
    }
  }
  if (!startNode || !endNode) return null
  try {
    const r = document.createRange()
    r.setStart(startNode, startLocal)
    r.setEnd(endNode, endLocal)
    return r
  } catch {
    return null
  }
}

function offsetOfPoint(segments, container, offset) {
  if (!container) return -1
  if (container.nodeType === 3) {
    const seg = segments.find((s) => s.node === container)
    return seg ? seg.start + Math.min(offset, seg.end - seg.start) : -1
  }
  const children = container.childNodes ?? []
  const target = children[offset] ?? children[Math.max(0, offset - 1)]
  if (!target) return -1
  const match = segments.find((s) => target === s.node || target.contains?.(s.node))
  return match ? match.start : -1
}

function loadStoredNotes(threadId) {
  if (!threadId) return []
  try {
    const raw = globalThis.sessionStorage?.getItem(`${STORAGE_PREFIX}${threadId}`)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveStoredNotes(threadId, notes) {
  if (!threadId) return
  try {
    if (!notes?.length) globalThis.sessionStorage?.removeItem(`${STORAGE_PREFIX}${threadId}`)
    else globalThis.sessionStorage?.setItem(`${STORAGE_PREFIX}${threadId}`, JSON.stringify(notes))
  } catch { /* ignore storage quota */ }
}

export function activate(loam) {
  const mainHost = loam.ui?.host
  if (!mainHost || !loam.places?.composer?.tool || !loam.places?.app?.overlay) return

  loam.ui.styles.add('page/style.css')

  let disposed = false
  let pendingSel = null
  let composing = null
  let notesOpenFor = null
  let selTimer = null
  let pointerInControl = false
  let nextId = 1
  const notesByThread = new Map()
  const composingInput = loam.ui.h('textarea', {
    class: 'rc-input',
    key: 'rc-comment-input',
    rows: '2',
    dir: 'auto',
    placeholder: 'Add your comment…',
    'aria-label': 'Comment on selected passage',
    oninput: (e) => {
      if (!composing) return
      composing.comment = e.target.value
      growComposingInput(e.target)
      schedule()
    },
    onkeydown: (e) => {
      if (!composing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        cancelComposing()
        return
      }
      if (e.isComposing || e.keyCode === 229) return
      const submitDesktop = !isCoarsePointer() && e.key === 'Enter' && !e.shiftKey
      const submitShortcut = (e.metaKey || e.ctrlKey) && e.key === 'Enter'
      if (submitDesktop || submitShortcut) {
        e.preventDefault()
        if (composing.comment.trim()) submitComposing()
      }
    },
  })

  function growComposingInput(el = composingInput) {
    if (!el?.style) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(140, Math.max(58, el.scrollHeight || 58))}px`
  }

  function panelHosts() {
    return typeof mainHost.panelHosts === 'function' ? mainHost.panelHosts() : [mainHost]
  }

  function panelKeyOf(host) {
    return host?.panelId === 'side' ? 'side' : 'main'
  }

  function hostByKey(key) {
    return panelHosts().find((h) => panelKeyOf(h) === key) ?? null
  }

  function panelRoot(host) {
    return host?.panelDOM ?? host?.root ?? document
  }

  function threadNotes(threadId, draftValue = null) {
    if (!threadId) return []
    if (!notesByThread.has(threadId)) {
      notesByThread.set(threadId, loadStoredNotes(threadId))
    }
    let list = notesByThread.get(threadId)
    if (draftValue !== null) {
      const synced = syncNotesWithDraft(list, draftValue)
      if (synced.length !== list.length) {
        list = synced
        notesByThread.set(threadId, list)
        saveStoredNotes(threadId, list)
      }
    }
    return list
  }

  function setThreadNotes(threadId, next) {
    notesByThread.set(threadId, next)
    saveStoredNotes(threadId, next)
  }

  function schedule() {
    if (!disposed) mainHost.schedule?.()
  }

  function findNoteRange(panelHost, note) {
    const root = panelRoot(panelHost)
    const article = [...root.querySelectorAll('.tt-message')].find(
      (el) => el.getAttribute('data-message-id') === note.messageId,
    )
    if (!article) return null
    const { fullText, segments } = collectTextSegments(article)
    if (!fullText) return null
    const start = findQuoteOccurrence(fullText, note.quote, note.prefix, note.suffix)
    if (start < 0) return null
    return rangeFromOffsets(segments, start, start + note.quote.length)
  }

  function syncHighlights() {
    if (typeof globalThis.Highlight !== 'function' || !globalThis.CSS?.highlights) return
    const savedRanges = []
    const activeRanges = []

    for (const host of panelHosts()) {
      const open = host.activeThread?.()
      if (!open?.thread?.id) continue
      const threadId = open.thread.id
      const draftVal = host.draft?.value ?? ''
      const notes = threadNotes(threadId, draftVal)
      for (const note of notes) {
        const range = findNoteRange(host, note)
        if (range) savedRanges.push(range)
      }
      if (composing && composing.threadId === threadId && composing.panelKey === panelKeyOf(host)) {
        const range = findNoteRange(host, composing)
        if (range) activeRanges.push(range)
      }
    }

    if (savedRanges.length) globalThis.CSS.highlights.set('rc-comment', new globalThis.Highlight(...savedRanges))
    else globalThis.CSS.highlights.delete('rc-comment')

    if (activeRanges.length) globalThis.CSS.highlights.set('rc-active', new globalThis.Highlight(...activeRanges))
    else globalThis.CSS.highlights.delete('rc-active')
  }

  function readSelectionState() {
    const sel = globalThis.getSelection?.()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
    const range = sel.getRangeAt(0)
    const startEl = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer
    const endEl = range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer
    if (!startEl || !endEl) return null
    if (startEl.closest(EXCLUDE_SELECTOR) || endEl.closest(EXCLUDE_SELECTOR)) return null

    const startMsg = startEl.closest('.tt-message[data-message-id]')
    const endMsg = endEl.closest('.tt-message[data-message-id]')
    if (!startMsg || startMsg !== endMsg) return null

    const startReadable = startEl.closest(READABLE_SELECTOR)
    const endReadable = endEl.closest(READABLE_SELECTOR)
    if (!startReadable || !endReadable) return null
    if (startReadable.closest('.fold-body, .tt-end, .tt-quote') || endReadable.closest('.fold-body, .tt-end, .tt-quote')) return null

    const msgPanel = startMsg.closest('[data-panel]')?.getAttribute('data-panel') ?? 'main'
    const host = panelHosts().find((h) => panelKeyOf(h) === msgPanel)
    const open = host?.activeThread?.()
    if (!host || !open?.thread?.id || open.readFailed || open.creating || open.createFailed || open.sending || host.state?.editor) return null

    const quote = quoteText(sel.toString())
    if (!quote) return null

    const rect = range.getBoundingClientRect()
    if (!rect || (!rect.width && !rect.height)) return null

    const { fullText, segments } = collectTextSegments(startMsg)
    const startOffset = offsetOfPoint(segments, range.startContainer, range.startOffset)
    const approxStart = startOffset >= 0
      ? fullText.indexOf(quote, Math.max(0, startOffset - 2))
      : fullText.indexOf(quote)
    const ctx = approxStart >= 0
      ? textContextAround(fullText, approxStart, approxStart + quote.length)
      : { prefix: '', suffix: '' }

    return {
      panelKey: panelKeyOf(host),
      threadId: open.thread.id,
      messageId: startMsg.getAttribute('data-message-id'),
      quote,
      prefix: ctx.prefix,
      suffix: ctx.suffix,
      rect: {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        width: rect.width,
        height: rect.height,
      },
    }
  }

  function refreshSelectionNow() {
    if (disposed || pointerInControl) return
    const next = readSelectionState()
    const changed = Boolean(next) !== Boolean(pendingSel)
      || next?.quote !== pendingSel?.quote
      || next?.messageId !== pendingSel?.messageId
      || next?.threadId !== pendingSel?.threadId
      || Math.abs((next?.rect?.top ?? 0) - (pendingSel?.rect?.top ?? 0)) > 4
    pendingSel = next
    if (changed) schedule()
  }

  function onSelectionChange() {
    if (disposed || pointerInControl) return
    clearTimeout(selTimer)
    selTimer = setTimeout(refreshSelectionNow, isCoarsePointer() ? 70 : 16)
  }

  function onPointerUp(e) {
    if (e.target?.closest?.('.rc-root')) return
    clearTimeout(selTimer)
    selTimer = setTimeout(refreshSelectionNow, 10)
  }

  function onKeyUp(e) {
    if (e.target?.closest?.('.rc-root')) return
    if (e.shiftKey || e.key.startsWith('Arrow')) {
      clearTimeout(selTimer)
      selTimer = setTimeout(refreshSelectionNow, 10)
    }
  }

  function onKeyDown(e) {
    if ((e.metaKey || e.ctrlKey) && e.altKey && e.key.toLowerCase() === 'm') {
      const active = document.activeElement
      if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return
      const sel = readSelectionState()
      if (!sel) return
      e.preventDefault()
      pendingSel = sel
      openComposingFromSelection()
    } else if (e.key === 'Escape' && composing) {
      e.preventDefault()
      cancelComposing()
    }
  }

  function onScroll(e) {
    if (!e.target?.classList?.contains?.('tt-stream')) return
    if (pendingSel) {
      const next = readSelectionState()
      if (!next) {
        pendingSel = null
        schedule()
      } else {
        pendingSel = next
        schedule()
      }
    }
    if (composing && !useInlineComposer()) {
      const host = hostByKey(composing.panelKey)
      const range = host ? findNoteRange(host, composing) : null
      if (range) {
        const rect = range.getBoundingClientRect()
        composing.rect = {
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
          width: rect.width,
          height: rect.height,
        }
        schedule()
      }
    }
  }

  function useInlineComposer() {
    return isCoarsePointer() || !mainHost.state?.wide
  }

  function openComposingFromSelection() {
    const sel = pendingSel ?? readSelectionState()
    if (!sel) return
    composing = {
      id: `rc-${Date.now()}-${nextId++}`,
      ...sel,
      comment: '',
    }
    pendingSel = null
    composingInput.value = ''
    try { globalThis.getSelection?.()?.removeAllRanges?.() } catch { /* ignore */ }
    syncHighlights()
    schedule()
    setTimeout(() => {
      if (disposed || !composing) return
      growComposingInput(composingInput)
      composingInput.focus({ preventScroll: true })
    }, 0)
  }

  function cancelComposing() {
    composing = null
    composingInput.value = ''
    syncHighlights()
    schedule()
  }

  function submitComposing() {
    if (!composing) return
    const comment = composing.comment.trim()
    if (!comment) return
    const host = hostByKey(composing.panelKey)
    const open = host?.activeThread?.()
    if (!host || !open?.thread?.id || open.thread.id !== composing.threadId || !host.draft) {
      cancelComposing()
      return
    }
    const blockText = formatCommentBlock(composing.quote, comment)
    const nextDraft = appendCommentToDraft(host.draft.value, composing.quote, comment)
    host.draft.value = nextDraft
    if (host.state?.editor && host.editorDraft) host.editorDraft.value = nextDraft
    host.growDraft?.()
    host.saveDraft?.()

    const current = threadNotes(composing.threadId, null)
    setThreadNotes(composing.threadId, [
      ...current,
      {
        id: composing.id,
        messageId: composing.messageId,
        quote: composing.quote,
        prefix: composing.prefix,
        suffix: composing.suffix,
        comment,
        blockText,
      },
    ])
    composing = null
    composingInput.value = ''
    syncHighlights()
    schedule()
  }

  function removeNote(host, note) {
    const open = host?.activeThread?.()
    if (!host || !open?.thread?.id || !host.draft) return
    const threadId = open.thread.id
    const nextDraft = removeCommentFromDraft(host.draft.value, note.blockText)
    host.draft.value = nextDraft
    if (host.state?.editor && host.editorDraft) host.editorDraft.value = nextDraft
    host.growDraft?.()
    host.saveDraft?.()
    const nextNotes = threadNotes(threadId, null).filter((item) => item.id !== note.id)
    setThreadNotes(threadId, nextNotes)
    if (!nextNotes.length && notesOpenFor === threadId) notesOpenFor = null
    syncHighlights()
    schedule()
  }

  function jumpToNote(host, note) {
    const range = findNoteRange(host, note)
    if (!range) return
    const el = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer
    el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  }

  function clampPopoverStyle(rect, widthPx, estimatedHeightPx, preferBelow = false) {
    const vw = layoutPx(globalThis.innerWidth || 1024)
    const vh = layoutPx(globalThis.innerHeight || 768)
    const leftRaw = layoutPx(rect.left)
    const topRaw = layoutPx(rect.top)
    const bottomRaw = layoutPx(rect.bottom)
    const left = Math.max(12, Math.min(vw - widthPx - 12, leftRaw))
    let top
    if (preferBelow) {
      top = bottomRaw + 8
      if (top + estimatedHeightPx > vh - 12) top = Math.max(12, topRaw - estimatedHeightPx - 8)
    } else {
      top = topRaw - estimatedHeightPx - 8
      if (top < 12) top = Math.min(vh - estimatedHeightPx - 12, bottomRaw + 8)
    }
    return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` }
  }

  function renderComposingCard(inline) {
    const { h } = loam.ui
    const canAdd = Boolean(composing.comment.trim())
    const cardClass = inline ? 'rc-root rc-compose-card' : 'rc-root rc-pop'
    const style = inline ? null : clampPopoverStyle(composing.rect, 368, 190, true)
    return h('div', {
      class: cardClass,
      key: inline ? 'rc-inline-compose' : 'rc-desktop-compose',
      style,
      role: 'dialog',
      'aria-label': 'Add comment to reply',
    },
      h('div', { class: 'rc-head' },
        h('div', { class: 'rc-quote', dir: 'auto', text: composing.quote }),
        h('button', {
          type: 'button',
          class: 'rc-close',
          'aria-label': 'Cancel comment',
          title: 'Cancel',
          onclick: cancelComposing,
        }, closeIcon(14)),
      ),
      loam.ui.kept(composingInput),
      h('div', { class: 'rc-foot' },
        !isCoarsePointer() ? h('span', { class: 'rc-hint', text: 'Enter adds · Shift+Enter line' }) : null,
        h('div', { class: 'rc-actions' },
          h('button', {
            type: 'button',
            class: 'rc-btn rc-cancel',
            text: 'Cancel',
            onclick: cancelComposing,
          }),
          h('button', {
            type: 'button',
            class: 'rc-btn rc-add',
            disabled: !canAdd,
            text: 'Add to reply',
            onclick: submitComposing,
          }),
        ),
      ),
    )
  }

  function renderNotesSummary(host, threadId, notes) {
    const { h } = loam.ui
    if (!notes.length) return null
    const expanded = notesOpenFor === threadId
    return h('div', { class: 'rc-root rc-notes-wrap', key: `rc-notes:${threadId}` },
      h('div', { class: 'rc-notes-bar' },
        h('button', {
          type: 'button',
          class: 'rc-notes-toggle',
          'aria-expanded': String(expanded),
          onclick: () => {
            notesOpenFor = expanded ? null : threadId
            schedule()
          },
        },
          commentIcon(13),
          h('span', { text: `${notes.length} ${notes.length === 1 ? 'highlighted note' : 'highlighted notes'} in reply` }),
        ),
      ),
      expanded ? h('div', { class: 'rc-notes-list', role: 'list', 'aria-label': 'Highlighted notes' },
        ...notes.map((note) => h('div', { class: 'rc-note-row', key: note.id, role: 'listitem' },
          h('button', {
            type: 'button',
            class: 'rc-note-jump',
            title: 'Jump to highlighted passage',
            onclick: () => jumpToNote(host, note),
          },
            h('span', { class: 'rc-note-q', dir: 'auto', text: snippetOf(note.quote, 64) }),
            h('span', { class: 'rc-note-c', dir: 'auto', text: snippetOf(note.comment, 64) }),
          ),
          h('button', {
            type: 'button',
            class: 'rc-note-del',
            title: 'Remove note from reply',
            'aria-label': 'Remove note from reply',
            onclick: () => removeNote(host, note),
          }, closeIcon(13)),
        )),
      ) : null,
    )
  }

  loam.places.app.overlay.add({
    id: 'reply-comments.overlay',
    slot: 'overlay',
    render: () => {
      if (disposed || useInlineComposer()) return null
      if (composing) return renderComposingCard(false)
      if (!pendingSel) return null
      const style = clampPopoverStyle(pendingSel.rect, 112, 36, false)
      return loam.ui.h('button', {
        type: 'button',
        class: 'rc-root rc-pill',
        key: 'rc-sel-pill',
        style,
        onpointerdown: (e) => {
          pointerInControl = true
          e.preventDefault()
        },
        onmousedown: (e) => e.preventDefault(),
        onclick: () => {
          pointerInControl = false
          openComposingFromSelection()
        },
      }, commentIcon(14), loam.ui.h('span', { text: 'Comment' }))
    },
  })

  loam.places.composer.tool.add({
    id: 'reply-comments.advice',
    slot: 'advice',
    render: (context) => {
      if (disposed || context?.target !== 'draft') return null
      const host = context.host ?? mainHost
      const open = host.activeThread?.()
      if (!open?.thread?.id || open.readFailed || open.creating || open.createFailed) return null
      const pKey = panelKeyOf(host)
      const threadId = open.thread.id
      const notes = threadNotes(threadId, host.draft?.value ?? '')
      const inline = useInlineComposer()
      const showInlineCompose = inline && composing && composing.panelKey === pKey && composing.threadId === threadId
      const showInlineSel = inline && !composing && pendingSel && pendingSel.panelKey === pKey && pendingSel.threadId === threadId

      if (!showInlineCompose && !showInlineSel && !notes.length) return null
      return loam.ui.h('div', { class: 'rc-root rc-advice', key: `rc-advice:${pKey}:${threadId}` },
        showInlineSel ? loam.ui.h('div', { class: 'rc-sel-bar', key: 'rc-sel-bar' },
          loam.ui.h('span', { class: 'rc-sel-preview', dir: 'auto', text: `“${snippetOf(pendingSel.quote, 46)}”` }),
          loam.ui.h('button', {
            type: 'button',
            class: 'rc-sel-go',
            onpointerdown: (e) => {
              pointerInControl = true
              e.preventDefault()
            },
            onmousedown: (e) => e.preventDefault(),
            onclick: () => {
              pointerInControl = false
              openComposingFromSelection()
            },
          }, commentIcon(14), loam.ui.h('span', { text: 'Comment' })),
        ) : null,
        showInlineCompose ? renderComposingCard(true) : null,
        renderNotesSummary(host, threadId, notes),
      )
    },
  })

  loam.events.on('rendered', () => {
    if (disposed) return
    if (composing) {
      const host = hostByKey(composing.panelKey)
      if (host?.activeThread?.()?.thread?.id !== composing.threadId) {
        composing = null
        composingInput.value = ''
      }
    }
    syncHighlights()
  })

  const onPointerReset = () => {
    if (pointerInControl) setTimeout(() => { pointerInControl = false }, 50)
  }

  document.addEventListener('selectionchange', onSelectionChange)
  document.addEventListener('pointerup', onPointerUp)
  document.addEventListener('pointercancel', onPointerReset)
  document.addEventListener('keyup', onKeyUp)
  document.addEventListener('keydown', onKeyDown)
  document.addEventListener('scroll', onScroll, true)

  refreshSelectionNow()
  syncHighlights()

  const cleanup = () => {
    disposed = true
    clearTimeout(selTimer)
    document.removeEventListener('selectionchange', onSelectionChange)
    document.removeEventListener('pointerup', onPointerUp)
    document.removeEventListener('pointercancel', onPointerReset)
    document.removeEventListener('keyup', onKeyUp)
    document.removeEventListener('keydown', onKeyDown)
    document.removeEventListener('scroll', onScroll, true)
    globalThis.CSS?.highlights?.delete?.('rc-comment')
    globalThis.CSS?.highlights?.delete?.('rc-active')
  }

  loam.own({ remove: cleanup })
  return cleanup
}
