import { expect, it } from 'vitest'
import { runWorker } from './index'

it('Google APIのグローバルが存在しない環境で外部副作用なく実行できる', () => {
  expect(runWorker()).toEqual({
    mode: 'mock',
    dryRun: true,
    ready: false,
    reason: 'PRODUCTION_ADAPTERS_NOT_IMPLEMENTED',
    dailyInboundLimit: 30,
  })
})
