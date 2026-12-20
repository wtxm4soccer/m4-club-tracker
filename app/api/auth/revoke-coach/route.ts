import { NextRequest, NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'

const admin = createAdminClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SECRET_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: caller } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (caller?.role !== 'director') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { coachId } = await req.json()
  if (!coachId) return NextResponse.json({ error: 'Missing coachId' }, { status: 400 })

  const { data: profile } = await admin.from('profiles').select('id, role').eq('coach_id', coachId).maybeSingle()
  if (!profile) return NextResponse.json({ error: 'This coach has no login to revoke' }, { status: 404 })
  if (profile.role === 'director' || profile.id === user.id) {
    return NextResponse.json({ error: 'Cannot revoke a director login' }, { status: 400 })
  }

  const { error } = await admin.auth.admin.updateUserById(profile.id, { ban_duration: '876000h' })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ ok: true })
}
