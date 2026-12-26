'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import AuthGate from '@/components/AuthGate'
import { supabase } from '@/lib/supabase-browser'
import { Mascot } from '@/components/Art'
import { useT } from '@/components/I18n'

interface Safe {
  id: string
  ean: string
  name: string | null
  brand: string | null
  image: string | null
  created_at: string
}

function SafeList() {
  const { t, locale } = useT()
  const [rows, setRows] = useState<Safe[] | null>(null)
  const [token, setToken] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [shareError, setShareError] = useState('')
  const link = token && typeof window !== 'undefined' ? `${window.location.origin}/liste/${token}` : ''

  useEffect(() => {
    supabase()
      .from('safe_list_shares')
      .select('token')
      .gt('expires_at', new Date().toISOString())
      .maybeSingle()
      .then(({ data }) => setToken((data as { token: string } | null)?.token ?? null))
  }, [])

  async function share() {
    setShareError('')
    let tk = token
    if (!tk) {
      // Én lenke per bruker: fjern en eventuelt utløpt, og lag en ny.
      await supabase().from('safe_list_shares').delete().neq('token', '')
      const { data, error } = await supabase().from('safe_list_shares').insert({}).select('token').single()
      if (error || !data) return setShareError(t('err.generic'))
      tk = (data as { token: string }).token
      setToken(tk)
    }
    const url = `${window.location.origin}/liste/${tk}`
    const text = t('list.shareText')
    if (navigator.share) {
      try {
        await navigator.share({ text, url })
        return
      } catch {
        /* avbrutt: vis lenken i stedet */
      }
    }
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      /* lenken vises under */
    }
  }

  async function stopShare() {
    await supabase().from('safe_list_shares').delete().neq('token', '')
    setToken(null)
  }

  async function load() {
    const { data } = await supabase().from('safe_products').select('id, ean, name, brand, image, created_at').order('name')
    setRows((data ?? []) as Safe[])
  }
  useEffect(() => {
    load()
  }, [])

  async function remove(id: string) {
    await supabase().from('safe_products').delete().eq('id', id)
    load()
  }

  return (
    <main className="page">
      <div className="hero-row">
        <div className="stack" style={{ gap: 6 }}>
          <h1>{t('safe.title')}</h1>
          <p className="muted">{t('safe.intro')}</p>
        </div>
        <Mascot mood="happy" size={84} />
      </div>
      <div className="seg" role="group" aria-label={t('hist.show')}>
        <Link href="/historikk" role="button">{t('nav.history')}</Link>
        <Link href="/trygge" role="button" aria-current="page">{t('safe.title')}</Link>
      </div>
      {rows === null ? (
        <div className="spinner" role="status" aria-label={t('loading')} />
      ) : !rows.length ? (
        <div className="empty">
          <p className="muted">{t('safe.empty')}</p>
          <Link className="btn btn-primary" href="/skann">{t('scanSomething')}</Link>
        </div>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          <section className="card stack" style={{ gap: 8 }}>
            <b>{t('list.shareTitle')}</b>
            <p className="small muted" style={{ margin: 0 }}>{t('list.shareIntro')}</p>
            <button className="btn btn-primary" onClick={share}>{copied ? t('list.copied') : token ? t('list.shareAgain') : t('list.share')}</button>
            {token && (
              <>
                <p className="tiny" style={{ margin: 0, wordBreak: 'break-all' }}>{link}</p>
                <button className="linkbtn small" style={{ alignSelf: 'flex-start' }} onClick={stopShare}>{t('list.stop')}</button>
              </>
            )}
            {shareError && <div className="alert error" role="alert">{shareError}</div>}
          </section>
          {rows.map((r) => (
            <div key={r.id} className="card row" style={{ gap: 12 }}>
              {r.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={r.image} alt="" width={48} height={48} style={{ objectFit: 'contain', borderRadius: 8, background: '#fff', flex: 'none' }} />
              ) : (
                <span aria-hidden="true" style={{ fontSize: 28 }}>⭐</span>
              )}
              <span className="stack" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                <span style={{ fontWeight: 700 }}>{r.name ?? r.ean}</span>
                <span className="small muted">{[r.brand, t('safe.savedOn', { date: new Date(r.created_at).toLocaleDateString(locale, { day: 'numeric', month: 'short' }) })].filter(Boolean).join(' · ')}</span>
              </span>
              <button className="btn btn-small" onClick={() => remove(r.id)} aria-label={`${t('remove')} ${r.name ?? r.ean}`}>{t('remove')}</button>
            </div>
          ))}
        </div>
      )}
    </main>
  )
}

export default function Page() {
  return (
    <AuthGate>
      <SafeList />
    </AuthGate>
  )
}
