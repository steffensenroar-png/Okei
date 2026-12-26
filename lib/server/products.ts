// Produktoppslag på strekkode: Kassalapp (norske varer) først, så Open Food Facts.

import { AllergenKey, keyFromName } from '../allergens'
import { NetQuantity, Nutrition, ProductData, StructuredStatus } from '../rules'
import { anonClient } from './auth'

const TIMEOUT_MS = 8000

async function getJson(url: string, headers: Record<string, string>): Promise<any | null> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal, cache: 'no-store' })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  } finally {
    clearTimeout(t)
  }
}

function mapContains(v: unknown): StructuredStatus {
  const s = String(v ?? '').toUpperCase()
  if (s === 'YES' || s === 'TRUE' || s === 'CONTAINS') return 'contains'
  if (s.includes('TRACE') || s === 'MAY_CONTAIN') return 'traces'
  if (s === 'NO' || s === 'FALSE') return 'free'
  return 'unknown'
}

const RANK: Record<StructuredStatus, number> = { contains: 3, traces: 2, free: 1, unknown: 0 }

function mergeStructured(
  into: Partial<Record<AllergenKey, StructuredStatus>>,
  key: AllergenKey,
  status: StructuredStatus
) {
  const cur = into[key]
  if (!cur || RANK[status] > RANK[cur]) into[key] = status
}

export async function kassalapp(ean: string): Promise<ProductData | null> {
  const key = process.env.KASSALAPP_API_KEY
  if (!key) return null
  const json = await getJson(`https://kassal.app/api/v1/products/ean/${encodeURIComponent(ean)}`, {
    Authorization: `Bearer ${key}`,
    Accept: 'application/json'
  })
  const data = json?.data
  if (!data) return null
  const products: any[] = Array.isArray(data.products) ? data.products : []
  if (!products.length) return null

  const first = products[0]
  const ingredients = products.map((p) => p?.ingredients).find((x) => typeof x === 'string' && x.trim()) ?? null

  const structured: Partial<Record<AllergenKey, StructuredStatus>> = {}
  const allergenLists: any[] = [data.allergens, ...products.map((p) => p?.allergens)].filter(Array.isArray)
  for (const list of allergenLists) {
    for (const a of list) {
      const k = keyFromName(String(a?.display_name ?? a?.name ?? a?.code ?? ''))
      if (k) mergeStructured(structured, k, mapContains(a?.contains))
    }
  }

  const nutritionList: any[] = [data.nutrition, ...products.map((p) => p?.nutrition)].find(
    (x) => Array.isArray(x) && x.length
  ) ?? []
  const labelList: any[] = [data.labels, ...products.map((p) => p?.labels)].filter(Array.isArray).flat()
  const labels = [...new Set(labelList.map((l) => String(l?.display_name ?? l?.name ?? '')).filter(Boolean))]

  return {
    mode: 'barcode',
    name: first?.name ?? null,
    brand: first?.brand ?? first?.vendor ?? null,
    ean,
    ingredientsText: ingredients,
    structured,
    nutrition: mapNutrition(nutritionList),
    netQuantity: mapQuantity(first?.weight, first?.weight_unit),
    labels,
    keyhole: labels.some((l) => /nøkkelhull|keyhole/i.test(l)),
    glutenFreeClaim: labels.some((l) => /glutenfri|gluten free|crossed grain/i.test(l)),
    image: products.map((p) => p?.image).find((x) => typeof x === 'string' && x) ?? null,
    source: 'Kassalapp (norske dagligvarekjeder)',
    found: true
  }
}

/** Netto mengde til gram eller milliliter. Ukjente enheter gir null. */
export function mapQuantity(amount: unknown, unit: unknown): NetQuantity | null {
  const v = Number(amount)
  if (!Number.isFinite(v) || v <= 0) return null
  const u = String(unit ?? '').trim().toLowerCase()
  const g: Record<string, number> = { g: 1, gr: 1, gram: 1, kg: 1000 }
  const ml: Record<string, number> = { ml: 1, cl: 10, dl: 100, l: 1000, liter: 1000 }
  if (g[u]) return { amount: Math.round(v * g[u]), unit: 'g' }
  if (ml[u]) return { amount: Math.round(v * ml[u]), unit: 'ml' }
  return null
}

/** Open Food Facts: næringsinnhold per 100 g/ml. */
function offNutrition(n: any): Nutrition | null {
  if (!n) return null
  const out: Nutrition = {}
  const pick = (k: string) => {
    const v = Number(n[`${k}_100g`])
    return Number.isFinite(v) ? v : undefined
  }
  const map: [keyof Nutrition, string][] = [
    ['energy_kcal', 'energy-kcal'], ['carbohydrates_g', 'carbohydrates'], ['sugars_g', 'sugars'],
    ['fiber_g', 'fiber'], ['protein_g', 'proteins'], ['fat_g', 'fat'], ['salt_g', 'salt']
  ]
  for (const [key, off] of map) {
    const v = pick(off)
    if (v != null) out[key] = v
  }
  return Object.keys(out).length ? out : null
}

/** Kassalapp oppgir næringsinnhold som liste med kode/visningsnavn. */
export function mapNutrition(list: any[]): Nutrition | null {
  const out: Nutrition = {}
  for (const n of list) {
    const name = `${n?.code ?? ''} ${n?.display_name ?? ''}`.toLowerCase()
    const v = Number(n?.amount)
    if (!Number.isFinite(v)) continue
    if (/kcal|kalori/.test(name)) out.energy_kcal = v
    else if (/sukker|sugar/.test(name)) out.sugars_g = v
    else if (/karbo|carb/.test(name)) out.carbohydrates_g = v
    else if (/fiber/.test(name)) out.fiber_g = v
    else if (/protein/.test(name)) out.protein_g = v
    else if (/mettet|saturated/.test(name)) continue
    else if (/fett|fat/.test(name)) out.fat_g = v
    else if (/salt/.test(name)) out.salt_g = v
  }
  return Object.keys(out).length ? out : null
}

const OFF_TAGS: Record<string, AllergenKey> = {
  'en:milk': 'milk',
  'en:eggs': 'egg',
  'en:peanuts': 'peanut',
  'en:nuts': 'nuts',
  'en:gluten': 'gluten',
  'en:soybeans': 'soy',
  'en:fish': 'fish',
  'en:crustaceans': 'crustaceans',
  'en:molluscs': 'molluscs',
  'en:sesame-seeds': 'sesame',
  'en:celery': 'celery',
  'en:mustard': 'mustard',
  'en:sulphur-dioxide-and-sulphites': 'sulphites',
  'en:lupin': 'lupin'
}

export async function openFoodFacts(ean: string): Promise<ProductData | null> {
  const fields = 'product_name,product_name_no,product_name_nb,brands,ingredients_text,ingredients_text_no,ingredients_text_nb,ingredients_text_en,allergens_tags,traces_tags,nutriments,product_quantity,product_quantity_unit'
  const json = await getJson(
    `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(ean)}.json?fields=${fields}`,
    { 'User-Agent': 'Okei/0.1 (lukket beta)', Accept: 'application/json' }
  )
  const p = json?.product
  if (!p || json?.status === 0) return null

  const structured: Partial<Record<AllergenKey, StructuredStatus>> = {}
  for (const tag of p.allergens_tags ?? []) if (OFF_TAGS[tag]) mergeStructured(structured, OFF_TAGS[tag], 'contains')
  for (const tag of p.traces_tags ?? []) if (OFF_TAGS[tag]) mergeStructured(structured, OFF_TAGS[tag], 'traces')

  const ingredients =
    [p.ingredients_text_no, p.ingredients_text_nb, p.ingredients_text, p.ingredients_text_en].find(
      (x: unknown) => typeof x === 'string' && x.trim()
    ) ?? null

  return {
    mode: 'barcode',
    name: p.product_name_no || p.product_name_nb || p.product_name || null,
    brand: p.brands || null,
    ean,
    ingredientsText: ingredients,
    structured,
    nutrition: offNutrition(p.nutriments),
    netQuantity: mapQuantity(p.product_quantity, p.product_quantity_unit ?? 'g'),
    source: 'Open Food Facts (åpen, brukerbidratt database)',
    found: true
  }
}

export async function lookupBarcode(ean: string): Promise<ProductData> {
  const k = await kassalapp(ean)
  if (k && (k.ingredientsText || Object.keys(k.structured ?? {}).length)) return k
  const o = await openFoodFacts(ean)
  if (o && (o.ingredientsText || Object.keys(o.structured ?? {}).length)) {
    return {
      ...o,
      name: k?.name ?? o.name,
      brand: k?.brand ?? o.brand,
      nutrition: k?.nutrition ?? o.nutrition,
      netQuantity: k?.netQuantity ?? o.netQuantity
    }
  }
  const c = await communityProduct(ean)
  if (c) return { ...c, name: k?.name ?? o?.name ?? c.name, brand: k?.brand ?? o?.brand ?? null, image: k?.image ?? null }
  if (k) return k
  if (o) return o
  return { mode: 'barcode', ean, source: 'Ingen treff', found: false }
}

/**
 * Varer som Okei-brukere har lest inn fra bilde når produktdata manglet.
 * Lest av bare én bruker: merkes «unverified» og kan aldri gi grønt (legibility partial).
 */
export async function communityProduct(ean: string): Promise<ProductData | null> {
  try {
    const { data } = await anonClient().rpc('community_product', { p_ean: ean })
    const c = data as {
      name?: string | null
      ingredients_text?: string
      traces_text?: string | null
      nutrition?: Nutrition | null
      net_quantity?: NetQuantity | null
      confirmations?: number
    } | null
    if (!c?.ingredients_text) return null
    const verified = (c.confirmations ?? 0) >= 2
    return {
      mode: 'barcode',
      ean,
      name: c.name ?? null,
      ingredientsText: c.ingredients_text,
      tracesText: c.traces_text ?? null,
      nutrition: c.nutrition ?? null,
      nutritionFromPhoto: true,
      netQuantity: c.net_quantity ?? null,
      legibility: verified ? 'good' : 'partial',
      community: verified ? 'verified' : 'unverified',
      source: 'Lest inn av Okei-brukere (foto av pakken)',
      found: true
    }
  } catch {
    return null
  }
}
