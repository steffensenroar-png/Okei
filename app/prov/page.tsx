import type { Metadata } from 'next'
import TryOkei from '@/components/TryOkei'

export const metadata: Metadata = { title: 'Prøv Okei uten konto', description: 'Velg allergier og skann en strekkode. Ingenting lagres.' }

export default function Page() {
  return <TryOkei />
}
