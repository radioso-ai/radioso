'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import {
  AUDIENCE_PULSE_REPORT_CHANGED,
  AUDIENCE_PULSE_REPORT_PREDATES_QUESTION_LISTS,
  AUDIENCE_PULSE_TOPIC_NOT_IN_REPORT,
  audiencePulseApi,
  getAudiencePulseErrorCode,
  type AudiencePulseTopicQuestion,
  type AudiencePulseTopicQuestionPage,
} from '@/lib/api-audience-pulse'
import { getApiErrorMessage, getApiErrorStatus } from '@/lib/api-error'

/**
 * `failed` alone is worth another try. `refresh-required`: the saved report keeps no list of the
 * topic's questions until it is refreshed. `report-changed`: a report was saved over the one shown.
 * `forbidden`: the teammate may not read conversations.
 */
type TopicQuestionsStatus = 'loading' | 'ready' | 'failed' | 'refresh-required' | 'report-changed' | 'forbidden'

interface TopicQuestionsState {
  questions: AudiencePulseTopicQuestion[]
  /** Where the next page starts; null once the topic's last member has been read. */
  nextOffset: number | null
  status: TopicQuestionsStatus
  error: string | null
}

/** A page adds the questions not already listed: one asked again under a refreshed report shows once. */
const withPage = (state: TopicQuestionsState, page: AudiencePulseTopicQuestionPage): TopicQuestionsState => {
  const listed = new Set(state.questions.map((question) => question.messageId))
  return {
    questions: [...state.questions, ...page.questions.filter((question) => !listed.has(question.messageId))],
    nextOffset: page.nextOffset,
    status: 'ready',
    error: null,
  }
}

const statusAfter = (error: unknown): TopicQuestionsStatus => {
  const code = getAudiencePulseErrorCode(error)
  if (code === AUDIENCE_PULSE_REPORT_PREDATES_QUESTION_LISTS) return 'refresh-required'
  if (code === AUDIENCE_PULSE_REPORT_CHANGED || code === AUDIENCE_PULSE_TOPIC_NOT_IN_REPORT) return 'report-changed'
  if (getApiErrorStatus(error) === 403) return 'forbidden'
  return 'failed'
}

/**
 * A topic's full question list in the report generated at `reportGeneratedAt`, read a page at a
 * time from the first render on. `loadMore` reads the next page, and after a failed read tries
 * that same page again.
 */
export function useTopicQuestions(topicId: string, reportGeneratedAt: string) {
  const [state, setState] = useState<TopicQuestionsState>({ questions: [], nextOffset: 0, status: 'loading', error: null })
  const controllerRef = useRef<AbortController | null>(null)

  const readPage = useCallback(async (offset: number) => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    try {
      const page = await audiencePulseApi.listTopicQuestions({ topicId, reportGeneratedAt, offset, signal: controller.signal })
      if (!controller.signal.aborted) setState((current) => withPage(current, page))
    } catch (error) {
      if (controller.signal.aborted) return
      const status = statusAfter(error)
      setState((current) => ({
        ...current,
        status,
        error: status === 'failed' ? getApiErrorMessage(error, 'Couldn’t load these questions.') : null,
      }))
    }
  }, [topicId, reportGeneratedAt])

  useEffect(() => {
    void readPage(0)
    return () => controllerRef.current?.abort()
  }, [readPage])

  const loadMore = () => {
    if (state.nextOffset === null || state.status === 'loading') return
    setState((current) => ({ ...current, status: 'loading', error: null }))
    void readPage(state.nextOffset)
  }

  return {
    questions: state.questions,
    status: state.status,
    error: state.error,
    hasMore: state.nextOffset !== null,
    loadMore,
  }
}
