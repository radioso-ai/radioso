import type { ComponentType } from 'react'

import type { CopilotMessageCard, CopilotOperatorMessage } from '@/lib/api-copilot'
import type { OnboardingBrief } from '@/lib/api-onboarding'
import type { OnboardingCardAnswer } from '@/lib/onboarding/card-answers'
import type { OnboardingCopy } from '@/lib/onboarding/copy'
import { FirstAnswerCard } from './first-answer'
import { QuestionCard } from './question'
import { SourcesCard } from './sources'

/** What every onboarding card receives: its card, its receipt once answered, and where a click goes. */
export interface OnboardingCardProps {
  card: CopilotMessageCard
  receipt: CopilotOperatorMessage | null
  answerable: boolean
  copy: OnboardingCopy
  brief: OnboardingBrief
  onAnswer: (answer: OnboardingCardAnswer) => void
  /** The card has work of its own in flight, such as an upload, that the thread's other cards and the send must wait for. */
  onWorkingChange: (working: boolean) => void
}

/** The onboarding thread's card types, by the card type the server names; any other card is not shown. */
export const onboardingCardRegistry: Readonly<Record<string, ComponentType<OnboardingCardProps>>> = {
  sources: SourcesCard,
  question: QuestionCard,
  first_answer: FirstAnswerCard,
}
