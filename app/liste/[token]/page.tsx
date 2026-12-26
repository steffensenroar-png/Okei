'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { Logo } from '@/components/Icons'
import { Mascot } from '@/components/Art'
import { LangPicker, useT } from '@/components/I18n'
import { supabase } from '@/lib/supabase-browser'
import { storeGet, storeSet } from '@/lib/client'

interface Item {
  ean: string
  name: string | null
  brand: string | null
  image: string | null
}

/** Delt liste over varer familien har lagret som trygge. Åpnes uten konto. Avkrysning ligger bare på denne enheten. */
export default function SharedList() {
  const { token } = useParams<{ token: string }>()
  const { t } = useT()
  const [data, setData] = useState<{ names: string[]; items: Item[] } | null | undefined>(undefined)
  const [done, setDone] = useState<string[]>([])
  const key = `okei.list.${token}`

  useEffect(() => {
    supabase()
      .rpc('get_shared_safe_list', { p_token: token })
      .then(({ data }) => setData((data as { names: string[]; items: Item[] } | null) ?? null))
    try {
      setDone(JSON.parse(storeGet(key) ?? '[]'))
    } catch {
      setDone([])
    }
  }, [token, key])

  function tick(ean: string) {
    const next = done.includes(ean) ? done.filter((x) => x !== ean) : [...done, ean]
    setDone(next)
    storeSet(key, JSON.stringify(next))
  }

  if (data === undefined)
    return (
      <main className="page center" style={{ alignItems: 'center' }}>
        <div className="spinner" role="status" aria-label={t('loading')} />
      </main>
    )
  if (data === null)
    return (
      <main className="page center">
        <Logo />
        <Mascot mood="unsure" size={120} />
        <h1>{t('card.gone')}</h1>
        <p className="muted">{t('list.goneText')}</p>
      </main>
    )

  return (
    <main className="page" style={{ paddingBottom: 40 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <Link href="/" style={{ textDecoration: 'none' }}><Logo /></Link>
        <LangPicker />
      </div>
      <h1>{data.names.length ? t('list.titleFor', { names: data.names }) : t('list.title')}</h1>
      <p className="muted">{t('list.intro')}</p>
      {!data.items.length ? (
        <p className="muted">{t('list.empty')}</p>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          {data.items.map((r) => (
            <label key={r.ean} className={`card row shop-item${done.includes(r.ean) ? ' done' : ''}`} style={{ gap: 12 }}>
              <input type="checkbox" checked={done.includes(r.ean)} onChange={() => tick(r.ean)} style={{ width: 24, height: 24, flex: 'none' }} />
              {r.image && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={r.image} alt="" width={44} height={44} style={{ objectFit: 'contain', borderRadius: 8, background: '#fff', flex: 'none' }} />
              )}
              <span className="stack" style={{ gap: 2, minWidth: 0 }}>
                <span style={{ fontWeight: 700 }}>{r.name ?? r.ean}</span>
                {r.brand && <span className="small muted">{r.brand}</span>}
              </span>
            </label>
          ))}
        </div>
      )}
      <p className="alert info small" style={{ margin: 0 }}>{t('list.warn')}</p>
      <p className="tiny" style={{ textAlign: 'center' }}>
        {t('list.footer')} <Link href="/prov">{t('list.try')}</Link>
      </p>
    </main>
  )
}
