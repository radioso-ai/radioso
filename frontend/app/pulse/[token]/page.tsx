import { SharedPulseReport } from '@/components/audience-pulse-share/shared-pulse-report'

export default async function SharedPulsePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  return <SharedPulseReport token={token} />
}
