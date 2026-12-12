'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import {
  AUDIENCE_PULSE_REPORT_CHANGED,
  AUDIENCE_PULSE_ROUTINE_NOT_IN_REPORT,
  audiencePulseApi,
  getAudiencePulseErrorCode,
  type AudiencePulseRoutineStoppedRun,
  type AudiencePulseRoutineStoppedRunPage,
} from '@/lib/api-audience-pulse'
import { getApiErrorMessage, getApiErrorStatus } from '@/lib/api-error'

/**
 * `failed` alone is worth another try. `report-changed`: a report was saved over the one shown.
 * `forbidden`: the teammate may not read conversations.
 */
type StoppedRunsStatus = 'loading' | 'ready' | 'failed' | 'report-changed' | 'forbidden'

interface StoppedRunsState {
  runs: AudiencePulseRoutineStoppedRun[]
  /** Where the next page starts; null once the last run has been read. */
  nextOffset: number | null
  status: StoppedRunsStatus
  error: string | null
}

const INITIAL: StoppedRunsState = { runs: [], nextOffset: 0, status: 'loading', error: null }

const withPage = (state: StoppedRunsState, page: AudiencePulseRoutineStoppedRunPage): StoppedRunsState => ({
  runs: [...state.runs, ...page.runs],
  nextOffset: page.nextOffset,
  status: 'ready',
  error: null,
})

const statusAfter = (error: unknown): StoppedRunsStatus => {
  const code = getAudiencePulseErrorCode(error)
  if (code === AUDIENCE_PULSE_REPORT_CHANGED || code === AUDIENCE_PULSE_ROUTINE_NOT_IN_REPORT) return 'report-changed'
  if (getApiErrorStatus(error) === 403) return 'forbidden'
  return 'failed'
}

/**
 * A routine's dropped and stuck runs in the report generated at `reportGeneratedAt`, the latest to
 * end first, read a page at a time; `stepId` keeps the runs that stopped at that step. `loadMore`
 * reads the next page, and after a failed read tries that same page again. Another step is another
 * list: key the component that holds it by the step.
 */
export function useRoutineStoppedRuns(routineId: string, reportGeneratedAt: string, stepId: string | null) {
  const [state, setState] = useState<StoppedRunsState>(INITIAL)
  const controllerRef = useRef<AbortController | null>(null)

  const readPage = useCallback(async (offset: number) => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    try {
      const page = await audiencePulseApi.listRoutineStoppedRuns({
        routineId,
        reportGeneratedAt,
        ...(stepId === null ? {} : { stepId }),
        offset,
        signal: controller.signal,
      })
      if (!controller.signal.aborted) setState((current) => withPage(current, page))
    } catch (error) {
      if (controller.signal.aborted) return
      const status = statusAfter(error)
      setState((current) => ({
        ...current,
        status,
        error: status === 'failed' ? getApiErrorMessage(error, 'Couldn’t load these runs.') : null,
      }))
    }
  }, [routineId, reportGeneratedAt, stepId])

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
    runs: state.runs,
    status: state.status,
    error: state.error,
    hasMore: state.nextOffset !== null,
    loadMore,
  }
}
