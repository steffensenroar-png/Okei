'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import BarcodeScanner from '@/components/BarcodeScanner'
import AllergenIcon from '@/components/AllergenIcon'
import { FlagIcon, Logo } from '@/components/Icons'
import { LangPicker, useT } from '@/components/I18n'
import { Insights, sourceText } from '@/components/ResultParts'
import { Mascot } from '@/components/Art'
import { ALLERGENS, AllergenKey } from '@/lib/allergens'
import { errorText, storeGet, storeSet } from '@/lib/client'
import type { Flag, Insight, Msg } from '@/lib/rules'

export const TRY_KEY = 'okei.try'
const FREE_SCANS = 3

interface TryState {
  name: string
  allergens: AllergenKey[]
  coeliac: boolean
  used: number
}

interface TryResult {
  flag: Flag
  headline: string
  headlineMsg?: Msg
  insights: Insight[]
  found: boolean
  product: { name: string | null; brand: string | null; ingredientsText: string | null; source: string }
}

const start: TryState = { name: '', allergens: [], coeliac: false, used: 0 }

/** Prøv Okei uten konto: velg allergier, skann strekkoder. Valgene ligger bare på denne enheten. */
export default function TryOkei() {
  const { t, f } = useT()
  const [st, setSt] = useState<TryState>(start)
  const [step, setStep] = useState<'pick' | 'scan'>('pick')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<TryResult | null>(null)
  const [round, setRound] = useState(0)

  useEffect(() => {
    try {
      const saved = JSON.parse(storeGet(TRY_KEY) ?? 'null') as TryState | null
      if (saved && Array.isArray(saved.allergens)) {
        setSt({ ...start, ...saved })
        if (saved.allergens.length || saved.coeliac) setStep('scan')
      }
    } catch {
      /* start på nytt */
    }
  }, [])

  function save(next: TryState) {
    setSt(next)
    storeSet(TRY_KEY, JSON.stringify(next))
  }

  function toggle(key: AllergenKey) {
    save({ ...st, allergens: st.allergens.includes(key) ? st.allergens.filter((k) => k !== key) : [...st.allergens, key] })
  }

  async function scan(ean: string) {
    setBusy(true)
    setError('')
    setResult(null)
    try {
      const res = await fetch('/api/try', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ean,
          name: st.name,
          allergens: st.allergens.map((key) => ({ key, severity: 'moderate' })),
          conditions: st.coeliac ? ['coeliac'] : []
        })
      })
      const json = await res.json()
      if (!res.ok) throw new Error(errorText(json))
      setResult(json)
      save({ ...st, used: st.used + 1 })
      setTimeout(() => document.getElementById('try-result')?.scrollIntoView({ behavior: 'smooth' }), 50)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('err.generic'))
    } finally {
      setBusy(false)
      setRound((r) => r + 1)
    }
  }

  const left = Math.max(0, FREE_SCANS - st.used)
  const picked = st.allergens.length > 0 || st.coeliac

  return (
    <main className="page" style={{ paddingBottom: 40 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <Link href="/" style={{ textDecoration: 'none' }}><Logo /></Link>
        <LangPicker />
      </div>

      {step === 'pick' ? (
        <>
          <div className="hero-row">
            <div className="stack" style={{ gap: 6 }}>
              <h1>{t('try.title')}</h1>
              <p className="muted">{t('try.intro')}</p>
            </div>
            <Mascot mood="wave" size={84} />
          </div>
          <label className="field">
            {t('try.who')}
            <input className="input" value={st.name} onChange={(e) => save({ ...st, name: e.target.value.slice(0, 40) })} placeholder={t('try.whoHint')} autoComplete="off" />
          </label>
          <div className="stack" style={{ gap: 8 }}>
            <span style={{ fontWeight: 700 }}>{t('try.pick')}</span>
            <div className="try-grid">
              {ALLERGENS.map((a) => (
                <button key={a.key} type="button" className="try-chip" aria-pressed={st.allergens.includes(a.key)} onClick={() => toggle(a.key)}>
                  <AllergenIcon k={a.key} size={24} />
                  {t(`allergen.${a.key}`)}
                </button>
              ))}
              <button type="button" className="try-chip" aria-pressed={st.coeliac} onClick={() => save({ ...st, coeliac: !st.coeliac })}>
                <AllergenIcon k="coeliac" size={24} />
                {t('cond.coeliac')}
              </button>
            </div>
          </div>
          <button className="btn btn-primary" disabled={!picked} onClick={() => setStep('scan')}>{t('try.go')}</button>
          <p className="tiny">{t('try.privacy')}</p>
        </>
      ) : (
        <>
          <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
            <h1 style={{ fontSize: 24 }}>{t('try.scanTitle')}</h1>
            <button className="linkbtn small" onClick={() => setStep('pick')}>{t('try.change')}</button>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            {t('try.checking', { items: [...st.allergens.map((k) => `@allergen.${k}`), ...(st.coeliac ? ['@cond.coeliac'] : [])] })}
          </p>

          {left > 0 ? (
            busy ? (
              <div className="row small muted"><div className="spinner" style={{ width: 20, height: 20 }} /> {t('card.checking')}</div>
            ) : (
              <BarcodeScanner key={round} onCode={scan} />
            )
          ) : (
            <section className="card stack" style={{ gap: 10 }}>
              <h2 style={{ margin: 0 }}>{t('try.doneTitle')}</h2>
              <p className="small" style={{ margin: 0 }}>{t('try.doneText')}</p>
              <Link className="btn btn-primary" href="/logg-inn">{t('try.signup')}</Link>
            </section>
          )}
          {left > 0 && <p className="tiny" style={{ textAlign: 'center' }}>{t('try.left', { n: left })}</p>}
          {error && <div className="alert error" role="alert">{error}</div>}

          {result && (
            <section id="try-result" className={`guest-result ${result.flag}`}>
              <div className="row" style={{ gap: 10 }}>
                <span className="flag-icon"><FlagIcon flag={result.flag} size={28} /></span>
                <div className="stack" style={{ gap: 2 }}>
                  <span className="small">{[result.product.name ?? t('card.theProduct'), result.product.brand].filter(Boolean).join(' · ')}</span>
                  <strong style={{ fontSize: 20 }}>{t(`word.${result.flag}`)}: {f(result.headlineMsg, result.headline)}</strong>
                </div>
              </div>
              <p style={{ fontWeight: 600 }}>{t(`card.action.${result.flag}`)}</p>
              {result.product.ingredientsText && <p className="small muted">{result.product.ingredientsText}</p>}
              <p className="tiny">{t('card.source', { source: sourceText(t, result.product.source) })}</p>
            </section>
          )}
          {result && <Insights items={result.insights} />}
          {result && left > 0 && (
            <section className="card stack" style={{ gap: 8 }}>
              <p className="small" style={{ margin: 0 }}>{t('try.more')}</p>
              <Link className="btn btn-primary" href="/logg-inn">{t('try.signup')}</Link>
            </section>
          )}
        </>
      )}
      <p className="tiny" style={{ textAlign: 'center' }}>{t('try.footer')}</p>
    </main>
  )
}
