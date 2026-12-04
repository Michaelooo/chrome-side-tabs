// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import fc from 'fast-check'
import { expect, it, vi } from 'vitest'
import App from '../src/sidepanel/App'

it('keeps a live group visible across ID replacement, hides closed groups and closes the clicked row immediately', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    await fc.assert(fc.asyncProperty(fc.uniqueArray(fc.integer({min:1, max:60}), {minLength:1,maxLength:6}), async ids => {
      const state = { groups: { 1: [
        {id:'keep',title:'Restored group',color:'blue',tabIds:ids,tabUrls:ids.map(id => 'https://example.org/' + id)},
        {id:'gone',title:'Vanished group',color:'red',tabIds:[-21],tabUrls:[]},
      ] } }
      const makeTabs = offset => ids.map((id,index) => ({id:id+offset, windowId:1, index, title:'News ' + id, url:'https://example.org/' + id}))
      let tabs = makeTabs(0)
      const callbacks = {}
      const events = Object.fromEntries(['Created','Updated','Removed','Activated','Moved','Detached','Attached','Replaced']
        .map(name => ['on'+name, {addListener: fn => {callbacks[name] = fn}, removeListener() {}}]))
      const remove = vi.fn(async () => {})
      vi.stubGlobal('chrome', { windows:{getCurrent: async () => ({id:1})}, tabs:{...events, query: async () => tabs, remove},
        storage:{local:{get:async key => ({[key]:state[key]}),set:async values => Object.assign(state, values)},session:{get:async () => ({})}} })
      const host = document.createElement('div')
      const root = createRoot(host)
      try {
        await act(async () => root.render(<App />))
        expect(host.textContent).toContain('Restored group')
        expect(host.textContent).not.toContain('Vanished group')
        tabs = makeTabs(100)
        await act(async () => { callbacks.Replaced(); await vi.advanceTimersByTimeAsync(120) })
        expect(host.textContent).toContain('Restored group')
        expect(host.textContent).not.toContain('未分组')
        const buttons = host.querySelectorAll('button[title="关闭标签"]')
        expect(buttons.length).toBe(ids.length)
        await act(async () => buttons[buttons.length - 1].click())
        expect(remove).toHaveBeenCalledWith(ids.at(-1) + 100)
        tabs = []
        await act(async () => { callbacks.Removed(); await vi.advanceTimersByTimeAsync(120) })
        expect(host.textContent).not.toContain('Restored group')
      } finally {
        await act(async () => root.unmount())
      }
    }), {numRuns: 16, seed: 11987})
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('resumes only recent chats and never overwrites a question sent while restore is pending', async () => {
  const { default: Assistant } = await import('../src/sidepanel/Assistant')
  const { chatStore } = await import('../src/lib/chat-store')
  const originalScroll = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = () => {}
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('chrome', {
    windows: { getAll: async () => [] }, storage: {local: {get:async () => ({})}},
  })
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now)
  try {
    await fc.assert(fc.asyncProperty(fc.boolean(), fc.integer({min:0, max:4*3600}), async (sendFirst, ageSeconds) => {
      let completeRead
      vi.spyOn(chatStore, 'list').mockImplementationOnce(() => new Promise(resolve => { completeRead = resolve }))
      const host = document.createElement('div')
      const root = createRoot(host)
      const savedText = 'prior-session-marker'
      try {
        await act(async () => root.render(<Assistant tabs={[]} groups={[]} origins={{}} embedded />))
        if (sendFirst) {
          const suggestion = [...host.querySelectorAll('button')].find(button => button.textContent === '哪些标签在摸鱼？')
          await act(async () => suggestion.click())
        }
        await act(async () => completeRead([{
          id:'old', updatedAt: now - ageSeconds * 1000, messages:[{id:'u',role:'user',text:savedText}],
        }]))
        expect(host.textContent.includes(savedText)).toBe(!sendFirst && ageSeconds <= 7200)
        if (sendFirst) expect(host.textContent).toContain('哪些标签在摸鱼？')
      } finally {
        await act(async () => root.unmount())
      }
    }), {numRuns:20, seed:1808, examples:[[false,7200],[false,7201],[true,0]]})
  } finally {
    if (originalScroll) HTMLElement.prototype.scrollIntoView = originalScroll
    else delete HTMLElement.prototype.scrollIntoView
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
