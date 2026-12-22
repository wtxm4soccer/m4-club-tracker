'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { Team, Player } from '@/lib/types'
import { ACTIVE_STATUSES, STATUS_COLORS } from '@/lib/types'
import {
  getTeams, getPlayers, upsertTeam, deleteTeam, uploadTeamMascot,
  upsertPlayer, seedPlayerDocuments, seedPlayerApparel, addPlayerToTeam,
} from '@/lib/supabase/queries'
import { getPlayerApparel, getDocumentsForPlayers, upsertDocument } from '@/lib/supabase/player-detail-queries'
import Modal from '@/components/Modal'
import PlayerForm from '@/components/PlayerForm'

// ── CSV helpers ──────────────────────────────────────────────────────────────

type ParsedPlayer = {
  first_name: string; last_name: string; dob: string | null; number: string | null
  parent_name: string | null; parent_phone: string | null; parent_email: string | null
  parent2_name: string | null; parent2_phone: string | null; parent2_email: string | null
  emergency_contact: string | null; emergency_phone: string | null
}

function fmtPhone(raw: string) {
  const d = raw.replace(/\D/g, '').slice(-10)
  return d.length === 10 ? `(${d.slice(0,3)}) ${d.slice(3,6)}-${d.slice(6)}` : d || null
}

function parseCSV(text: string): ParsedPlayer[] {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean)
  if (lines.length < 2) return []
  const headers = lines[0].split(',').map(h => h.replace(/^\uFEFF/, '').trim())
  const idx = (...names: string[]) => headers.findIndex(h => names.some(n => h.toLowerCase() === n.toLowerCase()))
  const iFirst = idx('First Name'), iLast = idx('Last Name'), iDOB = idx('Birthdate', 'DOB'), iNum = idx('#')
  const iP1First = idx('Parent One First Name'), iP1Last = idx('Parent One Last Name'), iP1Name = idx('Parent Name')
  const iP1Email = idx('Parent One Email', 'Parent Email'), iP1Phone = idx('Parent One Phone Number', 'Parent Phone')
  const iP2First = idx('Parent Two First Name'), iP2Last = idx('Parent Two Last Name'), iP2Name = idx('Parent 2 Name')
  const iP2Email = idx('Parent Two Email', 'Parent 2 Email'), iP2Phone = idx('Parent Two Phone Number', 'Parent 2 Phone')
  const iEC1First = idx('Emergency Contact One First Name'), iEC1Last = idx('Emergency Contact One Last Name'), iECName = idx('Emergency Contact')
  const iEC1Phone = idx('Emergency Contact One Phone Number', 'Emergency Phone')

  const players: ParsedPlayer[] = []
  for (let i = 1; i < lines.length; i++) {
    const cols: string[] = []; let cur = '', inQ = false
    for (const ch of lines[i]) {
      if (ch === '"') inQ = !inQ
      else if (ch === ',' && !inQ) { cols.push(cur.trim()); cur = '' }
      else cur += ch
    }
    cols.push(cur.trim())
    const get = (i: number) => (i >= 0 && i < cols.length ? cols[i] : '') || ''
    const fn = get(iFirst), ln = get(iLast)
    if (!fn && !ln) continue
    players.push({
      first_name: fn, last_name: ln, dob: get(iDOB) || null, number: get(iNum) || null,
      parent_name: [get(iP1First), get(iP1Last)].filter(Boolean).join(' ') || get(iP1Name) || null,
      parent_phone: fmtPhone(get(iP1Phone)), parent_email: get(iP1Email) || null,
      parent2_name: [get(iP2First), get(iP2Last)].filter(Boolean).join(' ') || get(iP2Name) || null,
      parent2_phone: fmtPhone(get(iP2Phone)), parent2_email: get(iP2Email) || null,
      emergency_contact: [get(iEC1First), get(iEC1Last)].filter(Boolean).join(' ') || get(iECName) || null,
      emergency_phone: fmtPhone(get(iEC1Phone)),
    })
  }
  return players
}

function downloadCSV(filename: string, rows: string[][]) {
  const content = rows.map(r => r.map(c => `"${(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')
  const blob = new Blob([content], { type: 'text/csv' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click()
  URL.revokeObjectURL(url)
}

// ────────────────────────────────────────────────────────────────────────────

export default function TeamsPage() {
  const router = useRouter()
  const [teams,   setTeams]   = useState<Team[]>([])
  const [players, setPlayers] = useState<Player[]>([])
  const [loading, setLoading] = useState(true)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})

  // Team form
  const [showTeamModal, setShowTeamModal]     = useState(false)
  const [editTeam, setEditTeam]               = useState<Team | null>(null)
  const [teamName, setTeamName]               = useState('')
  const [teamDivision, setTeamDivision]       = useState('')
  const [teamTemplateId, setTeamTemplateId]   = useState('')
  const [teamCalendarUrl, setTeamCalendarUrl] = useState('')
  const [mascotFile, setMascotFile]           = useState<File | null>(null)
  const [mascotPreview, setMascotPreview]     = useState<string>('')
  const [clearMascot, setClearMascot]         = useState(false)
  const [savingTeam, setSavingTeam]           = useState(false)

  // Player form
  const [showPlayerModal, setShowPlayerModal] = useState(false)
  const [defaultTeamId, setDefaultTeamId]     = useState<string>('')

  // Add from database
  const [showAddFromDb, setShowAddFromDb]     = useState(false)
  const [addFromDbTeamId, setAddFromDbTeamId] = useState<string>('')
  const [selectedPlayerIds, setSelectedPlayerIds] = useState<string[]>([])
  const [clubPassIds, setClubPassIds]         = useState<string[]>([])
  const [addingFromDb, setAddingFromDb]       = useState(false)
  const [dbSearch, setDbSearch]               = useState('')

  // Import CSV
  const [showImportModal, setShowImportModal] = useState(false)
  const [importTeamId, setImportTeamId]       = useState('')
  const [importNewTeam, setImportNewTeam]     = useState('')
  const [importParsed, setImportParsed]       = useState<ParsedPlayer[] | null>(null)
  const [importFileName, setImportFileName]   = useState('')
  const [importing, setImporting]             = useState(false)
  const [importResult, setImportResult]       = useState<{ imported: number; skipped: number } | null>(null)
  const [importMode, setImportMode]         = useState<'add' | 'update'>('add')
  const [updateResult, setUpdateResult]       = useState<{ updated: number; notFound: string[] } | null>(null)
  const importFileRef = useRef<HTMLInputElement>(null)

  // Export
  const [exportingTeamId, setExportingTeamId] = useState<string | null>(null)

  // Archived teams
  const [showArchived, setShowArchived] = useState(false)

  // Calendar share
  const [sharingCalendarId, setSharingCalendarId] = useState<string | null>(null)
  const [calendarShareMsg, setCalendarShareMsg]   = useState<Record<string, string>>({})

  // Doc packet bulk send
  const [sendingPacketTeamId, setSendingPacketTeamId] = useState<string | null>(null)
  const [packetMsg, setPacketMsg]                     = useState<Record<string, string>>({})

  async function handleShareCalendarToAll(team: Team) {
    if (!team.calendar_url) { alert('No calendar URL set for this team. Edit the team to add one.'); return }
    const eligible = playersForTeam(team.id).filter(p => ACTIVE_STATUSES.includes(p.status) && (p.parent_email || p.parent2_email))
    if (!eligible.length) { alert('No active players with a parent email on file.'); return }
    const totalEmails = eligible.reduce((n, p) => n + (p.parent_email ? 1 : 0) + (p.parent2_email ? 1 : 0), 0)
    if (!confirm(`Send the practice calendar to ${totalEmails} parent email${totalEmails > 1 ? 's' : ''}?`)) return
    setSharingCalendarId(team.id)
    let sent = 0
    for (const p of eligible) {
      const playerName = `${p.first_name} ${p.last_name}`
      const sends = []
      if (p.parent_email) {
        sends.push(fetch('/api/email/share-calendar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parentEmail: p.parent_email, parentName: p.parent_name ?? '', playerName, teamName: team.name, calendarUrl: team.calendar_url }),
        }))
      }
      if (p.parent2_email) {
        sends.push(fetch('/api/email/share-calendar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parentEmail: p.parent2_email, parentName: p.parent2_name ?? '', playerName, teamName: team.name, calendarUrl: team.calendar_url }),
        }))
      }
      const results = await Promise.all(sends)
      sent += results.filter(r => r.ok).length
    }
    setSharingCalendarId(null)
    setCalendarShareMsg(prev => ({ ...prev, [team.id]: `✓ Sent to ${sent} of ${totalEmails}` }))
    setTimeout(() => setCalendarShareMsg(prev => ({ ...prev, [team.id]: '' })), 5000)
  }

  async function handleSendDocPacketToAll(team: Team) {
    if (!team.docuseal_template_id) { alert('No DocuSeal template linked to this team. Edit the team to add one.'); return }
    // Anyone still on the roster (not Not Selected / Declined / Archived) with a parent email
    const confirmed = playersForTeam(team.id).filter(p => ACTIVE_STATUSES.includes(p.status) && p.parent_email)
    if (!confirmed.length) { alert('No players on this team with a parent email on file.'); return }
    setSendingPacketTeamId(team.id)
    let docs: Awaited<ReturnType<typeof getDocumentsForPlayers>> = []
    try { docs = await getDocumentsForPlayers(confirmed.map(p => p.id)) }
    catch { setSendingPacketTeamId(null); alert('Could not check document status. Try again.'); return }
    // Already got the packet = any document marked sent or signed
    const alreadyHave = new Set(docs.filter(d => d.status === 'sent' || d.status === 'signed').map(d => d.player_id))
    const eligible = confirmed.filter(p => !alreadyHave.has(p.id))
    const skipped = confirmed.length - eligible.length
    if (!eligible.length) {
      setSendingPacketTeamId(null)
      alert(`Everyone is already covered. All ${confirmed.length} player${confirmed.length > 1 ? 's' : ''} with a parent email have been sent or have signed.`)
      return
    }
    if (!confirm(`Send the document packet to ${eligible.length} player${eligible.length > 1 ? 's' : ''}?${skipped ? `\n\n${skipped} already sent or signed will be skipped.` : ''}`)) {
      setSendingPacketTeamId(null)
      return
    }
    let sent = 0
    const failures: string[] = []
    const today = new Date().toISOString().slice(0, 10)
    for (const p of eligible) {
      try {
        const send = () => fetch('/api/docuseal/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            templateId:  team.docuseal_template_id,
            playerName:  `${p.first_name} ${p.last_name}`,
            playerDob:   p.dob ?? '',
            parentName:  p.parent_name ?? '',
            parentEmail: p.parent_email,
          }),
        })
        // Space out sends; retry once only when rate limited (nothing was created, so no duplicates)
        await new Promise(r => setTimeout(r, 1000))
        let res = await send()
        if (res.status === 429) {
          await new Promise(r => setTimeout(r, 5000))
          res = await send()
        }
        if (res.ok) {
          sent++
          const data = await res.json().catch(() => null)
          const submissionId = String(data?.[0]?.submission_id ?? data?.id ?? '')
          for (const docType of ['Waiver', 'Medical Release', 'Family Code of Conduct', 'Player Participation'] as const) {
            try {
              await upsertDocument({ player_id: p.id, doc_type: docType, status: 'sent', date_sent: today, date_signed: null, external_id: submissionId })
            } catch { /* packet was sent; status tracking is best-effort */ }
          }
        } else {
          const err = await res.json().catch(() => null)
          failures.push(`${p.first_name} ${p.last_name}: ${typeof err?.error === 'string' ? err.error : JSON.stringify(err?.error ?? res.status)}`)
        }
      } catch (e) {
        failures.push(`${p.first_name} ${p.last_name}: ${e instanceof Error ? e.message : 'network error'}`)
      }
    }
    setSendingPacketTeamId(null)
    const summary = `Sent to ${sent} of ${eligible.length}${skipped ? ` (${skipped} skipped)` : ''}`
    if (failures.length) {
      setPacketMsg(prev => ({ ...prev, [team.id]: `⚠ ${summary}. ${failures.length} failed.` }))
      alert(`${summary}.\n\n${failures.length} failed:\n${failures.slice(0, 5).join('\n')}${failures.length > 5 ? '\n…' : ''}`)
    } else {
      setPacketMsg(prev => ({ ...prev, [team.id]: `✓ ${summary}` }))
      setTimeout(() => setPacketMsg(prev => ({ ...prev, [team.id]: '' })), 8000)
    }
  }

  async function handleResendPacketToAll(team: Team) {
    const roster = playersForTeam(team.id).filter(p => ACTIVE_STATUSES.includes(p.status))
    setSendingPacketTeamId(team.id)
    let docs: Awaited<ReturnType<typeof getDocumentsForPlayers>> = []
    try { docs = await getDocumentsForPlayers(roster.map(p => p.id)) }
    catch { setSendingPacketTeamId(null); alert('Could not check document status. Try again.'); return }
    const signedPlayers = new Set(docs.filter(d => d.status === 'signed').map(d => d.player_id))
    // One submission per player that was sent and isn't fully signed
    const targets = new Map<string, string>() // submissionId -> player name
    for (const d of docs) {
      if (d.status === 'sent' && d.external_id && !signedPlayers.has(d.player_id) && !targets.has(d.external_id)) {
        const p = roster.find(x => x.id === d.player_id)
        if (p) targets.set(d.external_id, `${p.first_name} ${p.last_name}`)
      }
    }
    if (!targets.size) { setSendingPacketTeamId(null); alert('No outstanding packets to resend. Everyone is either unsent or signed.'); return }
    if (!confirm(`Re-send the packet email to ${targets.size} famil${targets.size > 1 ? 'ies' : 'y'} who haven't signed? Anyone who already signed in DocuSeal is skipped automatically.`)) { setSendingPacketTeamId(null); return }
    let resent = 0, alreadySigned = 0
    const failures: string[] = []
    for (const [submissionId, name] of Array.from(targets.entries())) {
      try {
        const res = await fetch('/api/docuseal/resend', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ submissionId }),
        })
        const data = await res.json().catch(() => null)
        if (!res.ok) failures.push(`${name}: ${JSON.stringify(data?.error ?? res.status)}`)
        else if (data?.result === 'already_signed') alreadySigned++
        else resent++
      } catch (e) { failures.push(`${name}: ${e instanceof Error ? e.message : 'network error'}`) }
    }
    setSendingPacketTeamId(null)
    const summary = `Re-sent to ${resent}${alreadySigned ? `, ${alreadySigned} already signed` : ''}`
    if (failures.length) {
      setPacketMsg(prev => ({ ...prev, [team.id]: `⚠ ${summary}. ${failures.length} failed.` }))
      alert(`${summary}.\n\n${failures.length} failed:\n${failures.slice(0, 5).join('\n')}`)
    } else {
      setPacketMsg(prev => ({ ...prev, [team.id]: `✓ ${summary}` }))
      setTimeout(() => setPacketMsg(prev => ({ ...prev, [team.id]: '' })), 8000)
    }
  }

  async function handleArchiveTeam(team: Team) {
    const action = team.is_archived ? 'unarchive' : 'archive'
    if (!confirm(`${action === 'archive' ? 'Archive' : 'Unarchive'} ${team.name}?`)) return
    const updated = await upsertTeam({ id: team.id, name: team.name, is_archived: !team.is_archived })
    setTeams(prev => prev.map(t => t.id === team.id ? { ...t, is_archived: updated.is_archived } : t))
  }

  useEffect(() => {
    Promise.all([getTeams(), getPlayers()]).then(([t, p]) => {
      setTeams(t); setPlayers(p)
      if (t.length) setImportTeamId(t[0].id)
      setLoading(false)
    })
  }, [])

  function playersForTeam(teamId: string) {
    return players.filter(p => p.team_ids?.includes(teamId))
  }

  async function handleAddFromDb() {
    setAddingFromDb(true)
    await Promise.all(selectedPlayerIds.map(pid => addPlayerToTeam(pid, addFromDbTeamId, clubPassIds.includes(pid))))
    const updated = await getPlayers()
    setPlayers(updated)
    setShowAddFromDb(false)
    setSelectedPlayerIds([])
    setClubPassIds([])
    setDbSearch('')
    setAddingFromDb(false)
  }

  // ── Team form ────────────────────────────────────────────────────────────

  function openAddTeam() {
    setEditTeam(null); setTeamName(''); setTeamDivision(''); setTeamTemplateId('')
    setTeamCalendarUrl(''); setMascotFile(null); setMascotPreview(''); setShowTeamModal(true)
  }

  function openEditTeam(team: Team) {
    setEditTeam(team); setTeamName(team.name); setTeamDivision(team.division ?? '')
    setTeamTemplateId(team.docuseal_template_id ?? '')
    setTeamCalendarUrl(team.calendar_url ?? ''); setMascotFile(null)
    setMascotPreview(team.photo_url ?? ''); setClearMascot(false); setShowTeamModal(true)
  }

  function handleMascotPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return
    setMascotFile(file); setMascotPreview(URL.createObjectURL(file))
  }

  async function handleSaveTeam() {
    if (!teamName.trim()) return
    setSavingTeam(true)
    try {
      const saved = await upsertTeam({
        ...(editTeam ? { id: editTeam.id } : {}),
        name: teamName.trim(), division: teamDivision.trim() || null,
        docuseal_template_id: teamTemplateId.trim() || null,
        calendar_url: teamCalendarUrl.trim() || null,
      })
      if (mascotFile) {
        try {
          const url = await uploadTeamMascot(saved.id, mascotFile)
          await upsertTeam({ id: saved.id, name: saved.name, photo_url: url })
          saved.photo_url = url
        } catch (e: any) {
          alert(`Team saved but photo upload failed: ${e.message}`)
        }
      } else if (clearMascot) {
        await upsertTeam({ id: saved.id, name: saved.name, photo_url: null })
        saved.photo_url = null
      }
      setTeams(prev => {
        const idx = prev.findIndex(t => t.id === saved.id)
        if (idx >= 0) { const next = [...prev]; next[idx] = saved; return next }
        return [...prev, saved].sort((a, b) => a.name.localeCompare(b.name))
      })
      setExpanded(prev => ({ ...prev, [saved.id]: true }))
      setShowTeamModal(false)
    } catch (e: any) {
      alert(`Failed to save team: ${e.message}`)
    } finally {
      setSavingTeam(false)
    }
  }

  async function handleDeleteTeam(team: Team) {
    if (!confirm(`Delete "${team.name}"? All players in this team will become unassigned.`)) return
    await deleteTeam(team.id)
    setTeams(prev => prev.filter(t => t.id !== team.id))
  }

  function handlePlayerSaved(player: Player) {
    setPlayers(prev => {
      const idx = prev.findIndex(p => p.id === player.id)
      if (idx >= 0) { const next = [...prev]; next[idx] = player; return next }
      return [...prev, player]
    })
    setShowPlayerModal(false)
  }

  // ── Import CSV ───────────────────────────────────────────────────────────

  function openImportModal() {
    setImportParsed(null); setImportFileName(''); setImportNewTeam('')
    setImportResult(null); setUpdateResult(null); setImportMode('add')
    if (teams.length) setImportTeamId(teams[0].id)
    setShowImportModal(true)
  }

  function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return
    setImportFileName(file.name); setImportResult(null); setUpdateResult(null)
    const reader = new FileReader()
    reader.onload = ev => setImportParsed(parseCSV(ev.target?.result as string))
    reader.readAsText(file)
  }

  function findRosterMatch(p: ParsedPlayer): Player | null {
    const key = (s: string) => s.trim().toLowerCase()
    let matches = playersForTeam(importTeamId).filter(x => key(x.first_name) === key(p.first_name) && key(x.last_name) === key(p.last_name))
    if (matches.length > 1 && p.dob) matches = matches.filter(x => x.dob === p.dob)
    return matches.length === 1 ? matches[0] : null
  }

  async function handleBulkUpdate() {
    if (!importParsed) return
    setImporting(true)
    let updated = 0
    const notFound: string[] = []
    for (const p of importParsed) {
      const m = findRosterMatch(p)
      if (!m) { notFound.push(`${p.first_name} ${p.last_name}`); continue }
      const changes: Record<string, string> = {}
      const fields = ['number', 'parent_name', 'parent_phone', 'parent_email', 'parent2_name', 'parent2_phone', 'parent2_email', 'emergency_contact', 'emergency_phone'] as const
      for (const f of fields) if (p[f]) changes[f] = p[f] as string
      try {
        await upsertPlayer({ id: m.id, first_name: m.first_name, last_name: m.last_name, ...changes })
        updated++
      } catch { notFound.push(`${p.first_name} ${p.last_name} (save failed)`) }
    }
    setUpdateResult({ updated, notFound })
    setImportParsed(null); setImportFileName('')
    if (importFileRef.current) importFileRef.current.value = ''
    getPlayers().then(setPlayers)
    setImporting(false)
  }

  async function handleImport() {
    if (!importParsed) return
    setImporting(true)
    let resolved = importTeamId
    if (importNewTeam.trim()) {
      const t = await upsertTeam({ name: importNewTeam.trim() })
      setTeams(prev => [...prev, t].sort((a, b) => a.name.localeCompare(b.name)))
      resolved = t.id
    }
    let imported = 0, skipped = 0
    for (const p of importParsed) {
      try {
        const saved = await upsertPlayer({ ...p, team_id: resolved, positions: [], status: 'Prospective', team_reach: false })
        await seedPlayerDocuments(saved.id); await seedPlayerApparel(saved.id)
        imported++
      } catch { skipped++ }
    }
    setImportResult({ imported, skipped })
    setImportParsed(null); setImportFileName(''); setImportNewTeam('')
    if (importFileRef.current) importFileRef.current.value = ''
    getPlayers().then(setPlayers)
    setImporting(false)
  }

  // ── Export CSV per team ──────────────────────────────────────────────────

  async function exportTeamPlayRoster(team: Team) {
    const subset = playersForTeam(team.id)
    const rows = [
      ['#', 'First Name', 'Last Name', 'DOB', 'Positions', 'Status', 'Parent Name', 'Parent Phone', 'Parent Email', 'Emergency Contact', 'Emergency Phone'],
      ...subset.map(p => [
        p.number ?? '', p.first_name, p.last_name, p.dob ?? '',
        p.positions.join(', '), p.status,
        p.parent_name ?? '', p.parent_phone ?? '', p.parent_email ?? '',
        p.emergency_contact ?? '', p.emergency_phone ?? '',
      ])
    ]
    downloadCSV(`M4_Roster_${team.name.replace(/\s+/g, '_')}_${new Date().toISOString().slice(0,10)}.csv`, rows)
  }

  async function exportTeamApparelRoster(team: Team) {
    setExportingTeamId(team.id)
    const subset = playersForTeam(team.id).filter(p => p.status === 'Confirmed').sort((a, b) => a.last_name.localeCompare(b.last_name))
    const items = ['Shirt', 'Shorts', 'Pants', 'Jacket', 'Keeper Kit']
    const rows: string[][] = [['#', 'First Name', 'Last Name', ...items.map(i => i)]]
    for (const p of subset) {
      const apparel = await getPlayerApparel(p.id)
      const byItem = Object.fromEntries(apparel.map(a => [a.item, a]))
      rows.push([
        p.number ?? '',
        p.first_name,
        p.last_name,
        ...items.map(i => i === 'Keeper Kit' ? (byItem[i]?.status === 'issued' ? 'Yes' : '') : (byItem[i]?.size ?? '')),
      ])
    }
    downloadCSV(`M4_Apparel_${team.name.replace(/\s+/g, '_')}_${new Date().toISOString().slice(0,10)}.csv`, rows)
    setExportingTeamId(null)
  }

  if (loading) return <div className="px-5 pt-8 text-sm" style={{ color: '#6F6B62' }}>Loading…</div>

  return (
    <div className="flex flex-col min-h-full">
      {/* Sticky header */}
      <div className="sticky top-0 z-10 px-5 pt-5 pb-4" style={{ background: '#F6F3EE' }}>
        <div className="flex items-center justify-between gap-2">
          <h2
            className="text-3xl font-bold uppercase"
            style={{ fontFamily: "'Barlow Condensed', sans-serif", color: '#0A0A0A' }}
          >
            Teams
          </h2>
          <div className="flex items-center gap-2">
            <button
              onClick={openImportModal}
              className="text-sm font-semibold uppercase tracking-wider px-3 py-2 rounded-xl border"
              style={{ borderColor: '#E3DFD6', color: '#6F6B62' }}
            >
              ↑ CSV
            </button>
            <button
              onClick={openAddTeam}
              className="text-sm font-semibold uppercase tracking-wider px-4 py-2 rounded-xl text-white"
              style={{ background: '#FE5A01' }}
            >
              + Team
            </button>
          </div>
        </div>
      </div>

      {/* Scrollable team cards */}
      <div className="flex flex-col gap-3 px-5 pb-4">
        {teams.some(t => t.is_archived) && (
          <button
            onClick={() => setShowArchived(v => !v)}
            className="text-xs font-semibold uppercase tracking-wider text-left"
            style={{ color: '#9B968A' }}
          >
            {showArchived ? '▾ Hide Archived' : '▸ Show Archived'}
          </button>
        )}
        {teams.filter(t => showArchived ? true : !t.is_archived).map(team => {
          const teamPlayers = playersForTeam(team.id)
          const active = teamPlayers.filter(p => ACTIVE_STATUSES.includes(p.status))
          const isOpen = expanded[team.id]

          return (
            <div
              key={team.id}
              className="rounded-xl overflow-hidden"
              style={{ background: team.is_archived ? '#F6F3EE' : '#fff', boxShadow: '0 1px 2px rgba(21,21,26,0.06), 0 4px 14px rgba(21,21,26,0.06)', borderLeft: `4px solid ${team.is_archived ? '#9B968A' : '#0A0A0A'}`, opacity: team.is_archived ? 0.7 : 1 }}
            >
              {/* Team header row */}
              <div className="px-3 py-3">
                <div className="flex items-center gap-2">
                  {team.photo_url ? (
                    <img src={team.photo_url} alt={team.name}
                      style={{ width: 36, height: 36, objectFit: 'contain', borderRadius: 6, flexShrink: 0 }} />
                  ) : (
                    <div style={{ width: 36, height: 36, borderRadius: 6, background: '#F6F3EE', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16 }}>⚽</div>
                  )}
                  <button
                    className="flex-1 text-left min-w-0"
                    onClick={() => setExpanded(prev => ({ ...prev, [team.id]: !prev[team.id] }))}
                  >
                    <div className="font-bold uppercase leading-none truncate"
                      style={{ fontFamily: "'Barlow Condensed', sans-serif", color: '#0A0A0A', fontSize: 16 }}>
                      {team.name}
                    </div>
                    {team.division && (
                      <div className="text-xs mt-0.5 truncate" style={{ color: '#6F6B62' }}>{team.division}</div>
                    )}
                  </button>
                  <span className="text-xs font-semibold rounded-full px-2 py-0.5 shrink-0" style={{ background: '#F6F3EE', color: '#6F6B62' }}>
                    {active.length}
                  </span>
                  <button onClick={() => setExpanded(prev => ({ ...prev, [team.id]: !prev[team.id] }))}
                    className="text-xs shrink-0" style={{ color: '#6F6B62' }}>
                    {isOpen ? '▲' : '▼'}
                  </button>
                  <button onClick={() => openEditTeam(team)}
                    className="text-xs px-2 py-1 rounded shrink-0" style={{ color: '#6F6B62' }}>
                    Edit
                  </button>
                  <button onClick={() => handleArchiveTeam(team)}
                    className="text-xs px-2 py-1 rounded shrink-0" style={{ color: team.is_archived ? '#2F8F54' : '#D98E04' }}>
                    {team.is_archived ? 'Unarchive' : 'Archive'}
                  </button>
                  <button onClick={() => handleDeleteTeam(team)}
                    className="text-xs px-2 py-1 rounded shrink-0" style={{ color: '#E05A3A' }}>
                    Del
                  </button>
                </div>
              </div>

              {/* Mini roster */}
              {isOpen && (
                <div className="border-t px-4 py-2" style={{ borderColor: '#E3DFD6' }}>
                  {active.length === 0 ? (
                    <p className="text-xs py-2" style={{ color: '#6F6B62' }}>No active players yet.</p>
                  ) : (
                    <div className="flex flex-col">
                      {active
                        .sort((a, b) => Number(a.number ?? 99) - Number(b.number ?? 99))
                        .map(p => (
                          <button
                            key={p.id}
                            className="grid items-center py-1.5 w-full text-left rounded-lg px-1"
                            style={{
                              gridTemplateColumns: '10px 34px 1fr auto', gap: 8,
                              background: p.player_team_entries?.find(e => e.team_id === team.id)?.is_club_pass
                                ? 'rgba(254,90,1,0.12)' : 'transparent',
                            }}
                            onClick={() => router.push(`/players/${p.id}`)}
                          >
                            <div className="w-2 h-2 rounded-full" style={{ background: STATUS_COLORS[p.status] }} />
                            <span className="text-sm font-bold"
                              style={{ fontFamily: "'Barlow Condensed', sans-serif", color: '#FE5A01' }}>
                              {p.number ?? '—'}
                            </span>
                            <span className="text-sm" style={{ color: '#0A0A0A' }}>
                              {p.first_name} {p.last_name}
                              {p.player_team_entries?.find(e => e.team_id === team.id)?.is_club_pass && (
                                <span className="ml-1 text-xs font-bold" style={{ color: '#FE5A01' }}>CP</span>
                              )}
                            </span>
                            <span className="text-xs uppercase" style={{ color: '#6F6B62' }}>
                              {p.positions.slice(0, 2).join(', ')}
                            </span>
                          </button>
                        ))}
                    </div>
                  )}

                  {/* Actions */}
                  <div className="flex gap-2 mt-3 pb-1">
                    <button
                      onClick={() => { setDefaultTeamId(team.id); setShowPlayerModal(true) }}
                      className="flex-1 py-2 rounded-lg text-xs font-semibold uppercase tracking-wider text-white"
                      style={{ background: '#FE5A01' }}
                    >
                      + New Player
                    </button>
                    <button
                      onClick={() => { setAddFromDbTeamId(team.id); setSelectedPlayerIds([]); setClubPassIds([]); setDbSearch(''); setShowAddFromDb(true) }}
                      className="flex-1 py-2 rounded-lg text-xs font-semibold uppercase tracking-wider text-white"
                      style={{ background: '#2F8F54' }}
                    >
                      + From DB
                    </button>
                    <button
                      onClick={() => exportTeamPlayRoster(team)}
                      className="flex-1 py-2 rounded-lg text-xs font-semibold uppercase tracking-wider border"
                      style={{ borderColor: '#E3DFD6', color: '#6F6B62' }}
                    >
                      Roster CSV
                    </button>
                    <button
                      onClick={() => exportTeamApparelRoster(team)}
                      disabled={exportingTeamId === team.id}
                      className="flex-1 py-2 rounded-lg text-xs font-semibold uppercase tracking-wider border disabled:opacity-50"
                      style={{ borderColor: '#E3DFD6', color: '#6F6B62' }}
                    >
                      {exportingTeamId === team.id ? '…' : 'Apparel CSV'}
                    </button>
                  </div>
                  {team.calendar_url && (
                    <div className="pb-2">
                      <button
                        onClick={() => handleShareCalendarToAll(team)}
                        disabled={sharingCalendarId === team.id}
                        className="w-full py-2 rounded-lg text-xs font-semibold uppercase tracking-wider border disabled:opacity-50"
                        style={{ borderColor: '#FE5A01', color: '#FE5A01' }}
                      >
                        {sharingCalendarId === team.id ? 'Sending…' : '📅 Share Calendar to All Parents'}
                      </button>
                      {calendarShareMsg[team.id] && (
                        <p className="text-xs text-center mt-1 font-semibold" style={{ color: '#2F8F54' }}>
                          {calendarShareMsg[team.id]}
                        </p>
                      )}
                    </div>
                  )}
                  {team.docuseal_template_id && (
                    <div className="pb-2">
                      <button
                        onClick={() => handleSendDocPacketToAll(team)}
                        disabled={sendingPacketTeamId === team.id}
                        className="w-full py-2 rounded-lg text-xs font-semibold uppercase tracking-wider border disabled:opacity-50"
                        style={{ borderColor: '#2C3A52', color: '#2C3A52' }}
                      >
                        {sendingPacketTeamId === team.id ? 'Sending…' : '📄 Send Doc Packet to All'}
                      </button>
                      <button
                        onClick={() => handleResendPacketToAll(team)}
                        disabled={sendingPacketTeamId === team.id}
                        className="w-full mt-2 py-2 rounded-lg text-xs font-semibold uppercase tracking-wider border disabled:opacity-50"
                        style={{ borderColor: '#2C3A52', color: '#2C3A52' }}
                      >
                        🔔 Resend to Unsigned
                      </button>
                      {packetMsg[team.id] && (
                        <p className="text-xs text-center mt-1 font-semibold" style={{ color: '#2F8F54' }}>
                          {packetMsg[team.id]}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}

        {teams.length === 0 && (
          <p className="text-sm text-center py-8" style={{ color: '#6F6B62' }}>
            No teams yet. Tap <strong>+ Team</strong> to create one.
          </p>
        )}
      </div>

      {/* Team modal */}
      {showTeamModal && (
        <Modal title={editTeam ? 'Edit Team' : 'New Team'} onClose={() => setShowTeamModal(false)}>
          <div className="flex flex-col gap-4">
            <div>
              <label className="text-xs font-semibold uppercase tracking-wider block mb-1" style={{ color: '#6F6B62' }}>Team Name</label>
              <input
                autoFocus
                className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none"
                style={{ borderColor: '#E3DFD6' }}
                value={teamName} onChange={e => setTeamName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') handleSaveTeam() }}
                placeholder="e.g. U10 Boys"
              />
            </div>
            <div>
              <label className="text-xs font-semibold uppercase tracking-wider block mb-1" style={{ color: '#6F6B62' }}>Division</label>
              <input
                className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none"
                style={{ borderColor: '#E3DFD6' }}
                value={teamDivision} onChange={e => setTeamDivision(e.target.value)}
                placeholder="e.g. U10, U9 Rec, 8U Travel"
              />
            </div>
            <div>
              <label className="text-xs font-semibold uppercase tracking-wider block mb-1" style={{ color: '#6F6B62' }}>DocuSeal Template ID</label>
              <input
                className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none font-mono"
                style={{ borderColor: '#E3DFD6' }}
                value={teamTemplateId} onChange={e => setTeamTemplateId(e.target.value)}
                placeholder="e.g. 4464458"
              />
              <p className="text-xs mt-1" style={{ color: '#9B968A' }}>From DocuSeal → Templates → copy the ID from the URL</p>
            </div>
            <div>
              <label className="text-xs font-semibold uppercase tracking-wider block mb-1" style={{ color: '#6F6B62' }}>Practice Calendar URL</label>
              <input
                className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none"
                style={{ borderColor: '#E3DFD6' }}
                value={teamCalendarUrl} onChange={e => setTeamCalendarUrl(e.target.value)}
                placeholder="Paste Google Calendar share link…"
              />
              <p className="text-xs mt-1" style={{ color: '#9B968A' }}>Google Calendar → ⚙ Settings → Share → copy the public URL</p>
            </div>
            <div>
              <label className="text-xs font-semibold uppercase tracking-wider block mb-2" style={{ color: '#6F6B62' }}>Mascot Photo</label>
              <div className="flex items-center gap-3">
                {mascotPreview ? (
                  <img src={mascotPreview} alt="Mascot" style={{ width: 56, height: 56, objectFit: 'contain', borderRadius: 8, border: '1px solid #E3DFD6' }} />
                ) : (
                  <div style={{ width: 56, height: 56, borderRadius: 8, background: '#F6F3EE', border: '1px solid #E3DFD6', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24 }}>⚽</div>
                )}
                <label className="flex-1 cursor-pointer py-2 px-3 rounded-lg text-xs font-semibold uppercase text-center"
                  style={{ border: '1px dashed #E3DFD6', color: '#6F6B62' }}>
                  {mascotPreview ? 'Change Photo' : 'Upload Photo'}
                  <input type="file" accept="image/*" className="hidden" onChange={handleMascotPick} />
                </label>
                {mascotPreview && (
                  <button type="button" onClick={() => { setMascotPreview(''); setMascotFile(null); setClearMascot(true) }}
                    className="py-2 px-3 rounded-lg text-xs font-semibold uppercase"
                    style={{ background: '#FEE2E2', color: '#DC2626' }}>
                    Remove
                  </button>
                )}
              </div>
            </div>
            <div className="flex gap-3">
              <button onClick={() => setShowTeamModal(false)}
                className="flex-1 py-3 rounded-xl text-sm font-semibold uppercase border"
                style={{ borderColor: '#E3DFD6', color: '#6F6B62' }}>
                Cancel
              </button>
              <button onClick={handleSaveTeam} disabled={savingTeam || !teamName.trim()}
                className="flex-1 py-3 rounded-xl text-sm font-semibold uppercase text-white disabled:opacity-50"
                style={{ background: '#FE5A01' }}>
                {savingTeam ? 'Saving…' : editTeam ? 'Save' : 'Create Team'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Player modal */}
      {showPlayerModal && (
        <Modal title="Add Player" onClose={() => setShowPlayerModal(false)}>
          <PlayerForm
            teams={teams}
            player={{ team_id: defaultTeamId } as Player}
            onSave={handlePlayerSaved}
            onCancel={() => setShowPlayerModal(false)}
          />
        </Modal>
      )}

      {/* Add from DB modal */}
      {showAddFromDb && (() => {
        const teamName = teams.find(t => t.id === addFromDbTeamId)?.name ?? ''
        const alreadyOn = players.filter(p => p.team_ids?.includes(addFromDbTeamId)).map(p => p.id)
        const available = players
          .filter(p => !alreadyOn.includes(p.id))
          .filter(p => {
            const q = dbSearch.toLowerCase()
            return !q || `${p.first_name} ${p.last_name}`.toLowerCase().includes(q)
          })
          .sort((a, b) => a.last_name.localeCompare(b.last_name))
        return (
          <Modal title={`Add Players to ${teamName}`} onClose={() => setShowAddFromDb(false)}>
            <div className="flex flex-col gap-3">
              <input
                className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none"
                style={{ borderColor: '#E3DFD6' }}
                placeholder="Search players…"
                value={dbSearch}
                onChange={e => setDbSearch(e.target.value)}
              />
              <div className="flex flex-col gap-1 max-h-72 overflow-y-auto">
                {available.length === 0 && (
                  <p className="text-sm text-center py-4" style={{ color: '#9B968A' }}>No players available</p>
                )}
                {available.map(p => {
                  const isSelected = selectedPlayerIds.includes(p.id)
                  const isCp = clubPassIds.includes(p.id)
                  return (
                    <div key={p.id} className="flex items-center gap-2 px-2 py-2 rounded-lg" style={{ background: isSelected ? '#FFF8F5' : 'transparent' }}>
                      <input type="checkbox" checked={isSelected}
                        onChange={e => setSelectedPlayerIds(ids => e.target.checked ? [...ids, p.id] : ids.filter(i => i !== p.id))}
                        className="w-4 h-4 shrink-0" style={{ accentColor: '#FE5A01' }} />
                      <span className="text-sm font-medium flex-1">{p.last_name}, {p.first_name}</span>
                      <span className="text-xs" style={{ color: '#9B968A' }}>
                        {p.team_ids?.map(tid => teams.find(t => t.id === tid)?.name).filter(Boolean).join(', ')}
                      </span>
                      {isSelected && (
                        <label className="flex items-center gap-1 text-xs font-semibold cursor-pointer shrink-0"
                          style={{ color: isCp ? '#6B4FA0' : '#9B968A' }}>
                          <input type="checkbox" checked={isCp}
                            onChange={e => setClubPassIds(ids => e.target.checked ? [...ids, p.id] : ids.filter(i => i !== p.id))}
                            className="w-3 h-3" style={{ accentColor: '#6B4FA0' }} />
                          CP
                        </label>
                      )}
                    </div>
                  )
                })}
              </div>
              <div className="flex gap-2 pt-1">
                <button onClick={() => setShowAddFromDb(false)}
                  className="flex-1 py-2.5 rounded-xl text-sm font-semibold border"
                  style={{ borderColor: '#E3DFD6', color: '#6F6B62' }}>
                  Cancel
                </button>
                <button onClick={handleAddFromDb} disabled={selectedPlayerIds.length === 0 || addingFromDb}
                  className="flex-1 py-2.5 rounded-xl text-sm font-semibold text-white disabled:opacity-50"
                  style={{ background: '#FE5A01' }}>
                  {addingFromDb ? 'Adding…' : `Add ${selectedPlayerIds.length > 0 ? selectedPlayerIds.length : ''} Player${selectedPlayerIds.length !== 1 ? 's' : ''}`}
                </button>
              </div>
            </div>
          </Modal>
        )
      })()}

      {/* Import CSV modal */}
      {showImportModal && (
        <Modal title="Import Players" onClose={() => { setShowImportModal(false); setImportParsed(null); setImportResult(null) }}>
          <div className="flex flex-col gap-4">
            <div className="flex rounded-xl overflow-hidden border" style={{ borderColor: '#E3DFD6' }}>
              {(['add', 'update'] as const).map(m => (
                <button key={m} onClick={() => { setImportMode(m); setImportNewTeam(''); setImportParsed(null); setImportFileName(''); setImportResult(null); setUpdateResult(null); if (importFileRef.current) importFileRef.current.value = '' }}
                  className="flex-1 py-2 text-xs font-semibold uppercase tracking-wider"
                  style={{ background: importMode === m ? '#FE5A01' : '#fff', color: importMode === m ? '#fff' : '#6F6B62' }}>
                  {m === 'add' ? 'Add New Players' : 'Update Existing'}
                </button>
              ))}
            </div>
            {importMode === 'update' && (
              <p className="text-xs" style={{ color: '#6F6B62' }}>
                Matches each row to a player already on the selected team by first + last name, and updates only the columns that have a value. Blank cells are left alone. Nobody is added or removed.
              </p>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold uppercase tracking-wider block mb-1" style={{ color: '#6F6B62' }}>Existing Team</label>
                <select
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none"
                  style={{ borderColor: '#E3DFD6' }}
                  value={importTeamId}
                  onChange={e => setImportTeamId(e.target.value)}
                  disabled={!!importNewTeam.trim()}
                >
                  {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold uppercase tracking-wider block mb-1" style={{ color: '#6F6B62' }}>Or New Team</label>
                <input
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none"
                  style={{ borderColor: '#E3DFD6' }}
                  placeholder="e.g. U11 Boys"
                  disabled={importMode === 'update'}
                  value={importNewTeam}
                  onChange={e => setImportNewTeam(e.target.value)}
                />
              </div>
            </div>
            <p className="text-xs -mt-2" style={{ color: '#9B968A' }}>If both are filled, the new team name wins.</p>

            <label className="flex items-center gap-3">
              <span className="px-3 py-1.5 rounded text-sm font-semibold border cursor-pointer"
                style={{ borderColor: '#E3DFD6', color: '#0A0A0A' }}>
                Choose CSV
              </span>
              <span className="text-sm truncate" style={{ color: '#6F6B62' }}>{importFileName || 'No file chosen'}</span>
              <input ref={importFileRef} type="file" accept=".csv" className="hidden" onChange={handleImportFile} />
            </label>

            {importParsed && importParsed.length > 0 && (
              <div className="rounded-xl max-h-40 overflow-y-auto" style={{ background: '#F6F3EE' }}>
                {importParsed.map((p, i) => {
                  const matched = importMode === 'update' ? !!findRosterMatch(p) : null
                  return (
                    <div key={i} className="flex justify-between px-3 py-1.5 text-sm border-b" style={{ borderColor: '#E3DFD6' }}>
                      <span style={{ color: '#0A0A0A' }}>{p.first_name} {p.last_name}</span>
                      {matched === null
                        ? <span style={{ color: '#6F6B62' }}>{p.dob ?? '—'}</span>
                        : <span style={{ color: matched ? '#2F8F54' : '#E05A3A' }}>{matched ? 'will update' : 'not found'}</span>}
                    </div>
                  )
                })}
              </div>
            )}

            {updateResult && (
              <div className="rounded-xl p-3" style={{ background: updateResult.notFound.length ? '#FFF8EC' : '#F0FAF4' }}>
                <div className="font-bold text-center" style={{ fontFamily: "'Barlow Condensed', sans-serif", color: '#2F8F54', fontSize: 18 }}>
                  ✓ {updateResult.updated} updated
                </div>
                {updateResult.notFound.length > 0 && (
                  <p className="text-xs mt-1" style={{ color: '#D98E04' }}>
                    Not updated: {updateResult.notFound.join(', ')}
                  </p>
                )}
              </div>
            )}

            {importResult && (
              <div className="rounded-xl p-3 text-center" style={{ background: '#F0FAF4' }}>
                <div className="font-bold" style={{ fontFamily: "'Barlow Condensed', sans-serif", color: '#2F8F54', fontSize: 18 }}>
                  ✓ {importResult.imported} imported{importResult.skipped > 0 ? `, ${importResult.skipped} skipped` : ''}
                </div>
              </div>
            )}

            <div className="flex gap-3">
              <button onClick={() => { setShowImportModal(false); setImportParsed(null); setImportResult(null) }}
                className="flex-1 py-3 rounded-xl text-sm font-semibold uppercase border"
                style={{ borderColor: '#E3DFD6', color: '#6F6B62' }}>
                {importResult || updateResult ? 'Done' : 'Cancel'}
              </button>
              {importParsed && importParsed.length > 0 && (
                <button
                  onClick={importMode === 'update' ? handleBulkUpdate : handleImport}
                  disabled={importing || (!importTeamId && !importNewTeam.trim())}
                  className="flex-1 py-3 rounded-xl text-sm font-semibold uppercase text-white disabled:opacity-50"
                  style={{ background: '#FE5A01' }}
                >
                  {importing ? (importMode === 'update' ? 'Updating…' : 'Importing…')
                    : importMode === 'update' ? `Update ${importParsed.filter(p => findRosterMatch(p)).length} of ${importParsed.length}` : `Import ${importParsed.length}`}
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
