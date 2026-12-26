import { NextResponse } from 'next/server'
import { errorResponse, HttpError, userClient } from '@/lib/server/auth'
import { lookupBarcode } from '@/lib/server/products'
import { guessFood, readLabel, readMenu, withUsage } from '@/lib/server/vision'
import { evaluateFamily, evaluateMenu, ProductData, ProfileAllergen } from '@/lib/rules'
import type { ConditionKey } from '@/lib/allergens'
import { evaluateWishes, Wishes } from '@/lib/wishes'
import { ingredientsHash } from '@/lib/hash'

type ScanMode = 'barcode' | 'label' | 'food' | 'product' | 'menu'

export const runtime = 'nodejs'
export const maxDuration = 60

const MAX_IMAGE_BYTES = 3_500_000
const MAX_PROFILES = 8
const MEDIA = ['image/jpeg', 'image/png', 'image/webp'] as const

interface Body {
  mode: ScanMode
  profileIds?: string[]
  profileId?: string
  ean?: string
  image?: string
  mediaType?: (typeof MEDIA)[number]
  lang?: string
}

const LANGS = ['no', 'en', 'sv', 'da', 'fi', 'de', 'es', 'fr', 'it']
const AI_DAILY_LIMIT = Number(process.env.AI_DAILY_LIMIT || 30)

/** Vegetar og vegansk lå før som ønsker. Nå er de kosthold i regelmotoren. */
function dietFromWishes(c: ConditionKey[], w: Wishes | null): ConditionKey[] {
  if (c.includes('vegan') || c.includes('vegetarian')) return c
  if (w?.vegan) return [...c, 'vegan']
  if (w?.vegetarian) return [...c, 'vegetarian']
  return c
}

export async function POST(req: Request) {
  try {
    const { db, user } = await userClient(req)
    const body = (await req.json()) as Body

    if (!['barcode', 'label', 'food', 'product', 'menu'].includes(body.mode)) throw new HttpError(400, 'Ukjent modus')
    const ids = [...new Set((body.profileIds?.length ? body.profileIds : body.profileId ? [body.profileId] : []).map(String))]
    if (!ids.length) throw new HttpError(400, 'Velg minst én profil', 'pick_profile')
    if (ids.length > MAX_PROFILES) throw new HttpError(400, 'For mange profiler')

    // Åpen beta: tak på bildeskann (AI) per bruker per døgn. Telles i en logg som ikke kan slettes.
    if (body.mode !== 'barcode') {
      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
      const { count } = await db
        .from('usage_log')
        .select('id', { count: 'exact', head: true })
        .eq('owner_id', user.id)
        .eq('kind', 'ai')
        .gte('created_at', since)
      if ((count ?? 0) >= AI_DAILY_LIMIT)
        throw new HttpError(429, `Du har brukt ${AI_DAILY_LIMIT} bildeskann siste døgn. Strekkode virker fortsatt, og bildeskann åpner igjen i morgen.`, 'rate_limit', { n: AI_DAILY_LIMIT })
      await db.from('usage_log').insert({ owner_id: user.id, kind: 'ai' })
    }
    // Logg tokenforbruket etter AI-kallet, så admin ser faktisk kostnad.
    const track = async <T,>(fn: () => Promise<T>): Promise<T> => {
      const r = await withUsage(fn)
      await db.from('usage_log').insert({ owner_id: user.id, kind: 'ai_tokens', input_tokens: r.input, output_tokens: r.output, model: r.model })
      return r.value
    }

    const { data: rows, error: pErr } = await db
      .from('family_profiles')
      .select('id, name, allergens, custom_terms, conditions, wishes, created_at')
      .in('id', ids)
      .order('created_at')
    if (pErr || !rows?.length) throw new HttpError(404, 'Fant ikke profilene', 'no_profiles')

    const profiles = rows.map((r) => ({
      id: r.id,
      name: r.name,
      allergens: (r.allergens ?? []) as ProfileAllergen[],
      customTerms: r.custom_terms ?? [],
      conditions: dietFromWishes((r.conditions ?? []) as ConditionKey[], r.wishes as Wishes | null)
    }))
    const base = {
      owner_id: user.id,
      profile_id: rows[0].id,
      profile_ids: rows.map((r) => r.id),
      profile_name: rows.map((r) => r.name).join(', '),
      mode: body.mode
    }

    let image = ''
    let media: (typeof MEDIA)[number] = 'image/jpeg'
    if (body.mode !== 'barcode') {
      image = String(body.image ?? '').replace(/^data:[^,]+,/, '')
      media = MEDIA.includes(body.mediaType as any) ? body.mediaType! : 'image/jpeg'
      if (!image) throw new HttpError(400, 'Mangler bilde', 'missing_image')
      if ((image.length * 3) / 4 > MAX_IMAGE_BYTES) throw new HttpError(413, 'Bildet er for stort', 'image_too_big')
    }

    // Meny: én vurdering per rett.
    if (body.mode === 'menu') {
      const menu = await track(() => readMenu(image, media))
      if (!menu || !menu.dishes.length) throw new HttpError(422, 'Fant ingen meny på bildet. Ta bilde av menyen eller allergenlisten, så tett at teksten er lesbar.', 'no_menu')
      const ev = evaluateMenu(menu.dishes, profiles)
      const { data: scan, error } = await db
        .from('scans')
        .insert({
          ...base,
          product_name: menu.place ? `Meny: ${menu.place}` : 'Meny',
          source: 'Foto av meny (lest av AI)',
          flag: ev.flag,
          headline: ev.headline,
          result: { menu: true, dishes: ev.dishes, insights: ev.insights, people: [], place: menu.place, headlineMsg: ev.headlineMsg }
        })
        .select('id')
        .single()
      if (error || !scan) throw new HttpError(500, 'Kunne ikke lagre resultatet', 'save_failed')
      return NextResponse.json({ id: scan.id, flag: ev.flag })
    }

    let contributed = false
    let product: ProductData
    if (body.mode === 'barcode') {
      const ean = String(body.ean ?? '').replace(/\D/g, '')
      if (ean.length < 8 || ean.length > 14) throw new HttpError(400, 'Ugyldig strekkode', 'bad_barcode')
      product = await lookupBarcode(ean)
    } else if (body.mode === 'food') {
      product = await track(() => guessFood(image, media))
    } else {
      product = await track(() => readLabel(image, media, body.mode === 'product' ? 'product' : 'food', LANGS.includes(String(body.lang)) ? String(body.lang) : 'no'))
    }

    // Ukjent strekkode + lesbart bilde av ingredienslisten: varen lagres for alle (uten persondata).
    const forEan = String(body.ean ?? '').replace(/\D/g, '')
    if (body.mode === 'label' && forEan.length >= 8 && forEan.length <= 14 && product.legibility === 'good' && (product.ingredientsText ?? '').trim().length >= 10) {
      product.ean = forEan
      const hash = ingredientsHash(product.ingredientsText)
      if (hash) {
        await db.rpc('contribute_product', {
          p_ean: forEan,
          p_name: product.name ?? null,
          p_ingredients: product.ingredientsText!.trim().slice(0, 6000),
          p_traces: (product.tracesText ?? '').trim().slice(0, 2000),
          p_hash: hash,
          p_nutrition: product.nutrition ?? null,
          p_quantity: product.netQuantity ?? null
        })
        contributed = true
      }
    }

    const family = evaluateFamily(product, profiles)
    const people = family.people.map((p) => {
      const r = rows.find((x) => x.id === p.profileId)
      const wishes = evaluateWishes(product, (r?.wishes ?? null) as Wishes | null)
      return wishes.length ? { ...p, wishes } : p
    })

    // Trygg vare med ny ingrediensliste?
    let changed: { savedAt: string; oldText: string | null } | null = null
    if (product.ean && product.ingredientsText) {
      const { data: safe } = await db
        .from('safe_products')
        .select('ingredients_hash, ingredients_text, created_at')
        .eq('ean', product.ean)
        .maybeSingle()
      const now = ingredientsHash(product.ingredientsText)
      if (safe?.ingredients_hash && now && safe.ingredients_hash !== now) {
        changed = { savedAt: safe.created_at, oldText: safe.ingredients_text }
      }
    }

    const { data: scan, error: sErr } = await db
      .from('scans')
      .insert({
        ...base,
        ean: product.ean ?? null,
        product_name: product.name ?? null,
        source: product.source,
        flag: family.flag,
        headline: family.headline,
        result: {
          family: people.length > 1,
          contributed,
          // Profiler med diabetes får karbohydrater fra merkingen. Påvirker ikke flagget.
          carbFor: rows.filter((r) => ((r.conditions ?? []) as string[]).includes('diabetes')).map((r) => r.name as string),
          people,
          evaluation: people[0].evaluation,
          insights: family.insights,
          headlineMsg: family.headlineMsg,
          changed,
          fetchedAt: new Date().toISOString(),
          product: {
            name: product.name,
            brand: product.brand ?? null,
            ean: product.ean ?? null,
            image: product.image ?? null,
            ingredientsText: product.ingredientsText ?? null,
            tracesText: product.tracesText ?? null,
            legibility: product.legibility ?? null,
            confidence: product.confidence ?? null,
            likely: product.likely ?? null,
            nutrition: product.nutrition ?? null,
            netQuantity: product.netQuantity ?? null,
            nutritionFromPhoto: product.nutritionFromPhoto ?? false,
            grainInfo: product.grainInfo ?? null,
            keyhole: product.keyhole ?? false,
            labels: product.labels ?? [],
            glutenFreeClaim: product.glutenFreeClaim ?? false,
            translatedText: product.translatedText ?? null,
            language: product.language ?? null,
            community: product.community ?? null,
            found: product.found
          }
        }
      })
      .select('id')
      .single()
    if (sErr || !scan) throw new HttpError(500, 'Kunne ikke lagre resultatet', 'save_failed')

    return NextResponse.json({ id: scan.id, flag: family.flag, headline: family.headline, headlineMsg: family.headlineMsg ?? null, name: product.name ?? null })
  } catch (e) {
    return errorResponse(e, 'scan error')
  }
}
