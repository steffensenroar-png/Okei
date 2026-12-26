import { createHash } from 'crypto'
import { NextResponse } from 'next/server'
import { anonClient, errorResponse, HttpError } from '@/lib/server/auth'
import { lookupBarcode } from '@/lib/server/products'
import { evaluateFamily, ProfileAllergen } from '@/lib/rules'
import { ALLERGENS, ConditionKey } from '@/lib/allergens'

export const runtime = 'nodejs'
export const maxDuration = 30

const KEYS = new Set<string>(ALLERGENS.map((a) => a.key))
const CONDITIONS: ConditionKey[] = ['coeliac', 'lactose', 'vegetarian', 'vegan', 'diabetes']
const SEVERITY = ['mild', 'moderate', 'severe']

/**
 * Prøv Okei uten konto: bare strekkode (ingen AI-kostnad), ingenting lagres.
 * Allergiene sendes med forespørselen og kastes etterpå. Grense per nettverksadresse, lagret som hash.
 */
export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      ean?: string
      name?: string
      allergens?: { key?: string; severity?: string }[]
      conditions?: string[]
    }
    const ean = String(body.ean ?? '').replace(/\D/g, '')
    if (ean.length < 8 || ean.length > 14) throw new HttpError(400, 'Ugyldig strekkode', 'bad_barcode')
    const allergens = (Array.isArray(body.allergens) ? body.allergens : [])
      .filter((a) => KEYS.has(String(a.key)))
      .slice(0, 14)
      .map((a) => ({ key: a.key, severity: SEVERITY.includes(String(a.severity)) ? a.severity : 'moderate' })) as ProfileAllergen[]
    const conditions = (Array.isArray(body.conditions) ? body.conditions : []).filter((c): c is ConditionKey => CONDITIONS.includes(c as ConditionKey))
    if (!allergens.length && !conditions.length) throw new HttpError(400, 'Velg minst én allergi', 'try_pick')

    const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'ukjent'
    const key = createHash('sha256').update(`okei-try:${ip}`).digest('hex').slice(0, 40)
    const { data: ok } = await anonClient().rpc('use_try_scan', { p_key: key })
    if (!ok) throw new HttpError(429, 'Du har brukt opp prøveskannene for i dag. Lag en gratis konto for å fortsette.', 'try_limit')

    const product = await lookupBarcode(ean)
    const name = String(body.name ?? '').trim().slice(0, 40)
    const family = evaluateFamily(product, [{ id: 'try', name, allergens, customTerms: [], conditions }])
    return NextResponse.json({
      flag: family.flag,
      headline: family.headline,
      headlineMsg: family.headlineMsg,
      insights: family.insights,
      found: product.found,
      product: {
        name: product.name ?? null,
        brand: product.brand ?? null,
        ingredientsText: product.ingredientsText ?? null,
        source: product.source
      }
    })
  } catch (e) {
    return errorResponse(e, 'try scan error')
  }
}
