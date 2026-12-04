import { provenance } from '../lib/provenance'
import { refreshBadge } from './badge'
import { logger } from '../lib/logger'

export function initTabWatcher() {
  chrome.tabs.onCreated.addListener(tab => {
    // 记录来源链路：openerTabId 只在 onCreated 这一刻拿得到
    provenance.record(tab).catch(err => logger.warn('Failed to record tab origin', err))
    refreshBadge()
  })
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.pinned !== undefined || changeInfo.groupId !== undefined
      || changeInfo.status === 'complete' || changeInfo.url || changeInfo.title) {
      refreshBadge()
    }
  })
  chrome.tabs.onRemoved.addListener(tabId => {
    provenance.forget(tabId).catch(err => logger.warn('Failed to forget tab origin', err))
    refreshBadge()
  })
  chrome.tabs.onActivated.addListener(refreshBadge)
  chrome.tabs.onMoved.addListener(refreshBadge)
  chrome.tabs.onDetached.addListener(refreshBadge)
  chrome.tabs.onAttached.addListener(refreshBadge)
  logger.info('Tab watcher initialized')
}
