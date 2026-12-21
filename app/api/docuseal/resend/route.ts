import { NextRequest, NextResponse } from 'next/server'

// Re-sends the DocuSeal email to the Parent submitter of an existing submission,
// only if they haven't completed it yet.
export async function POST(req: NextRequest) {
  const { submissionId } = await req.json()
  if (!submissionId) return NextResponse.json({ error: 'Missing submissionId' }, { status: 400 })

  const headers = { 'X-Auth-Token': process.env.DOCUSEAL_API_KEY!, 'Content-Type': 'application/json' }

  const subRes = await fetch(`https://api.docuseal.com/submissions/${encodeURIComponent(submissionId)}`, { headers })
  const sub = await subRes.json()
  if (!subRes.ok) return NextResponse.json({ error: sub }, { status: subRes.status })

  const parent = (sub.submitters ?? []).find((s: { role?: string }) => s.role === 'Parent')
  if (!parent) return NextResponse.json({ error: 'No Parent submitter on this submission' }, { status: 404 })
  if (parent.status === 'completed' || parent.completed_at) {
    return NextResponse.json({ result: 'already_signed' })
  }

  const res = await fetch(`https://api.docuseal.com/submitters/${parent.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ send_email: true }),
  })
  const data = await res.json()
  if (!res.ok) return NextResponse.json({ error: data }, { status: res.status })
  return NextResponse.json({ result: 'resent' })
}
