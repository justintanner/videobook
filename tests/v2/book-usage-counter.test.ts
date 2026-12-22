import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BookUsageCounter } from '@/components/videobook/BookUsageCounter'
import { parseBookUsage } from '@/videobook/book-usage'
import type { ChatModelOption } from '@/videobook/chat-models'

const chatModel: ChatModelOption = {
  id: 'gemini:gemini-4-neon',
  label: 'Neon 4',
  description: 'Gemini 4 Neon through Google AI Studio',
  provider: 'gemini',
  providerLabel: 'Google AI Studio',
  model: 'gemini-4-neon',
  reasoning: 'xhigh',
  billing: 'plan-credits',
  credential: 'GEMINI_API_KEY',
  available: true,
  rate: {
    kind: 'tokens',
    inputUsdPerMillion: 3,
    outputUsdPerMillion: 15,
    cacheReadUsdPerMillion: 0.15,
    asOf: '2026-12-13',
  },
  allowance: {
    summary: 'Google AI Pro $10/mo · Ultra 5x $40/mo · Ultra 20x $100/mo',
    detail: 'Eligible Google AI Pro and Ultra plans include monthly Gemini API credits.',
    docsUrl: 'https://aistudio.google.com/docs/google-ai-plans#claim-api-credits',
  },
}

const analysisModel: ChatModelOption = {
  id: 'kie:gpt-6-3-astra',
  label: 'Astra 6.3',
  description: 'OpenAI Astra 6.3 through Kie',
  provider: 'kie',
  providerLabel: 'Kie',
  model: 'gpt-6-3-astra',
  reasoning: 'medium',
  billing: 'paid',
  credential: 'KIE_API_KEY',
  available: true,
  rate: {
    kind: 'tokens',
    inputUsdPerMillion: 2.4,
    outputUsdPerMillion: 12,
    cacheReadUsdPerMillion: 0.12,
    asOf: '2026-12-13',
  },
}

describe('BookUsageCounter cost analysis presentation', () => {
  it('shows active chat and analysis routes plus provider, model, billing mode, and Apicity rates in breakdowns and recent usage', () => {
    const snapshot = parseBookUsage({
      trackedSince: 1_760_000_000_000,
      currency: 'USD',
      incomplete: false,
      totals: {
        count: 3,
        inputTokens: 2000,
        outputTokens: 500,
        cachedTokens: 200,
        missingTokens: 0,
        reportedUsd: 0,
        estimatedUsd: 0.25,
        unpriced: 0,
        pendingCount: 0,
        pendingUsd: 0,
      },
      groups: [
        {
          activity: 'chat',
          provider: 'openai',
          model: 'gpt-6.3-astra',
          count: 1,
          inputTokens: 2000,
          outputTokens: 500,
          cachedTokens: 200,
          missingTokens: 0,
          reportedUsd: 0,
          estimatedUsd: 0.04,
          unpriced: 0,
          pendingCount: 0,
          pendingUsd: 0,
        },
        {
          activity: 'images',
          provider: 'flow2api',
          model: 'nano-banana-3',
          count: 1,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          missingTokens: 0,
          reportedUsd: 0,
          estimatedUsd: 0,
          unpriced: 0,
          pendingCount: 0,
          pendingUsd: 0,
        },
        {
          activity: 'images',
          provider: 'fal',
          model: 'fal-ai/flux-2-flex',
          count: 1,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          missingTokens: 0,
          reportedUsd: 0,
          estimatedUsd: 0.21,
          unpriced: 0,
          pendingCount: 0,
          pendingUsd: 0,
        },
      ],
      recent: [
        {
          id: 'r1',
          provider: 'openai',
          model: 'gpt-6.3-astra',
          activity: 'chat',
          status: 'completed',
          basis: 'estimated',
          externalId: null,
          inputTokens: 2000,
          outputTokens: 500,
          cachedTokens: 200,
          tokenBased: true,
          costUsd: 0.04,
          units: null,
          unit: null,
          rateSource: null,
          pricingVersion: null,
          artifactId: null,
          operation: 'chat',
          warnings: [],
          estimateUsd: null,
          estimateSource: null,
          estimateRateAsOf: null,
          actualBasis: 'derived',
          cacheWriteTokens: null,
          listUsd: null,
          notebookId: null,
          cellId: null,
          jobId: null,
          runId: null,
          createdAt: 1_760_000_001_000,
          updatedAt: 1_760_000_001_000,
        },
        {
          id: 'r2',
          provider: 'flow2api',
          model: 'nano-banana-3',
          activity: 'images',
          status: 'completed',
          basis: 'free',
          externalId: null,
          inputTokens: null,
          outputTokens: null,
          cachedTokens: null,
          tokenBased: false,
          costUsd: 0,
          units: null,
          unit: null,
          rateSource: null,
          pricingVersion: null,
          artifactId: null,
          operation: 'generate_media',
          warnings: [],
          estimateUsd: 0,
          estimateSource: 'free',
          estimateRateAsOf: null,
          actualBasis: null,
          cacheWriteTokens: null,
          listUsd: null,
          notebookId: null,
          cellId: null,
          jobId: null,
          runId: null,
          createdAt: 1_760_000_002_000,
          updatedAt: 1_760_000_002_000,
        },
      ],
      models: {
        'openai:gpt-6.3-astra': {
          providerLabel: 'OpenAI',
          modelLabel: 'GPT-6.3 Astra',
          billing: 'plan-credits',
          rate: { kind: 'tokens', inputUsdPerMillion: 8, outputUsdPerMillion: 40, cacheReadUsdPerMillion: 0.4, asOf: '2026-12-13' },
          allowance: {
            summary: 'ChatGPT Pro $100–$500/mo · Business up to $500/mo',
            detail: 'Eligible ChatGPT Pro and Business plans include monthly API credits.',
          },
        },
        'flow2api:nano-banana-3': {
          providerLabel: 'Flow2API',
          modelLabel: 'Nano Banana 3',
          billing: 'plan',
          rate: null,
        },
        'fal:fal-ai/flux-2-flex': {
          providerLabel: 'FAL',
          modelLabel: 'Flux 2 Flex',
          billing: 'paid',
          rate: { kind: 'dynamic' },
        },
      },
    })

    const html = renderToStaticMarkup(createElement(BookUsageCounter, {
      bookName: 'Launch Story',
      enabled: true,
      snapshot,
      stale: false,
      onRetry: () => undefined,
      activeChatModel: chatModel,
      activeAnalysisModel: analysisModel,
    }))

    expect(html).toContain('aria-label="Active models"')
    expect(html).toContain('Google AI Studio · Gemini 4 Neon')
    expect(html).toContain('Plan credits + API')
    expect(html).toContain('$3 in / $15 out per 1M tokens · $0.15 cached')
    expect(html).toContain('Google AI Pro $10/mo · Ultra 5x $40/mo · Ultra 20x $100/mo')
    expect(html).toContain('Kie · GPT-6.3 Astra')
    expect(html).toContain('$2.40 in / $12 out per 1M tokens · $0.12 cached')

    const breakdown = html.slice(html.indexOf('aria-label="Usage by activity"'), html.indexOf('aria-label="Recent usage"'))
    expect(breakdown).toContain('OpenAI · GPT-6.3 Astra')
    expect(breakdown).toContain('Plan credits + API')
    expect(breakdown).toContain('ChatGPT Pro $100–$500/mo · Business up to $500/mo')
    expect(breakdown).toContain('$8 / $40 per 1M')
    expect(breakdown).toContain('Flow2API · Nano Banana 3')
    expect(breakdown).toContain('Usage plan')
    expect(breakdown).toContain('Included in plan')
    expect(breakdown).toContain('FAL · Flux 2 Flex')
    expect(breakdown).toContain('Pay-per-use API')
    expect(breakdown).toContain('Dynamic rate')

    const recent = html.slice(html.indexOf('aria-label="Recent usage"'))
    expect(recent).toContain('OpenAI · GPT-6.3 Astra')
    expect(recent).toContain('Plan credits + API')
    expect(recent).toContain('$8 / $40 per 1M')
    expect(recent).toContain('Flow2API · Nano Banana 3')
    expect(recent).toContain('Included in plan')
    expect(recent).toContain('Rates from Apicity.')
  })
})
