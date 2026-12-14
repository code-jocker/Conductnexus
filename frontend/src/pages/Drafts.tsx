import { useEffect, useRef, useState } from 'react'
import { CloudOff, CloudUpload, RefreshCw, Trash2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import { api, apiError, post } from '../lib/api'
import { dataUrlToFile, listOfflineDrafts, removeOfflineDraft, updateOfflineDraft, clearOfflineDrafts, type OfflineIncidentDraft } from '../lib/offline'
import { formatDateTime } from '../lib/utils'
import { Alert, Badge, Button, Card, CardHeader, EmptyState, PageHeader, StatusBadge } from '../components/ui'
import { useToast } from '../components/toast'
import { useOnlineStatus } from '../lib/pwa'

type SyncResult = { localId: string; status: 'synced' | 'conflict' | 'rejected'; incidentId?: string; reference?: string; error?: string }

const statusTone: Record<string, string> = {
  synced: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900',
  conflict: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
  rejected: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900',
}

export function DraftsPage() {
  const { success, error: toastError } = useToast()
  const [drafts, setDrafts] = useState<OfflineIncidentDraft[]>([])
  const [syncing, setSyncing] = useState(false)
  const [results, setResults] = useState<SyncResult[]>([])
  const online = useOnlineStatus()
  const autoSyncAttempted = useRef(false)

  const refresh = () => {
    void listOfflineDrafts().then(setDrafts)
  }

  useEffect(() => {
    refresh()
    const handler = () => refresh()
    window.addEventListener('cn-offline-drafts', handler)
    window.addEventListener('storage', handler)
    return () => {
      window.removeEventListener('cn-offline-drafts', handler)
      window.removeEventListener('storage', handler)
    }
  }, [])

  const sync = async () => {
    if (!drafts.length) return
    setSyncing(true)
    try {
      // The API limits each request to 50 incidents. Chunk expanded group drafts
      // so a class-sized batch never fails just because it exceeds that limit.
      const syncDrafts = drafts.flatMap((d) => d.studentIds.map((studentId) => ({
        localId: `${d.localId}:${studentId}`,
        studentId,
        offenceId: d.offenceId,
        description: d.description,
        occurredAt: d.occurredAt,
        location: d.location || undefined,
        safeguardingFlag: d.safeguarding || undefined,
        immediateAction: d.immediateAction || undefined,
        witnesses: d.witnesses?.length ? d.witnesses : undefined,
        clientSubmissionId: `${d.clientSubmissionId}:${studentId}`,
      })))
      const syncResults: SyncResult[] = []
      for (let offset = 0; offset < syncDrafts.length; offset += 50) {
        const response = await post<{ results: SyncResult[]; syncedAt: string }>('/sync/incidents', {
          drafts: syncDrafts.slice(offset, offset + 50),
        })
        syncResults.push(...response.results)
      }
      setResults(syncResults)
      const resultByLocalId = new Map(syncResults.map((result) => [result.localId, result]))
      let fullySynced = 0
      let needsAttention = 0
      for (const original of drafts) {
        let working = original
        const remainingIds: string[] = []
        const remainingNames: string[] = []
        const remainingRefs: string[] = []

        for (let index = 0; index < original.studentIds.length; index++) {
          const studentId = original.studentIds[index]
          const result = resultByLocalId.get(`${original.localId}:${studentId}`)
          let studentSynced = result?.status === 'synced' && Boolean(result.incidentId)

          if (studentSynced && result?.incidentId) {
            for (let fileIndex = 0; fileIndex < working.evidenceFiles.length; fileIndex++) {
              const evidence = working.evidenceFiles[fileIndex]
              if (evidence.uploadedForStudentIds?.includes(studentId)) continue
              try {
                const file = dataUrlToFile(evidence.dataUrl, evidence.name)
                const form = new FormData()
                form.append('file', file)
                form.append('linkedType', 'incident')
                form.append('linkedId', result.incidentId)
                form.append('classification', 'confidential')
                form.append('description', `Offline incident evidence: ${evidence.name}`)
                await api.post('/evidence', form, { headers: { 'Content-Type': 'multipart/form-data' } })
                const updatedEvidence = [...working.evidenceFiles]
                updatedEvidence[fileIndex] = {
                  ...evidence,
                  uploadedForStudentIds: [...(evidence.uploadedForStudentIds ?? []), studentId],
                }
                working = { ...working, evidenceFiles: updatedEvidence }
                // Persist each successful file immediately so a later upload failure
                // cannot cause the same evidence to be uploaded again on retry.
                await updateOfflineDraft(working)
              } catch (uploadError) {
                studentSynced = false
                toastError(`Evidence upload for ${original.studentNames[index] ?? 'student'} failed: ${apiError(uploadError)}`)
                break
              }
            }
          }

          if (studentSynced) {
            fullySynced++
          } else {
            needsAttention++
            remainingIds.push(studentId)
            remainingNames.push(original.studentNames[index] ?? 'Student')
            remainingRefs.push(original.studentRefs[index] ?? '')
          }
        }

        if (!remainingIds.length) {
          await removeOfflineDraft(original.localId)
        } else {
          // Keep only learners whose incident or evidence still needs attention.
          await updateOfflineDraft({
            ...working,
            studentIds: remainingIds,
            studentNames: remainingNames,
            studentRefs: remainingRefs,
          })
        }
      }
      refresh()
      if (fullySynced) success(`${fullySynced} incident${fullySynced === 1 ? '' : 's'} and evidence synced`)
      if (needsAttention) toastError(`${needsAttention} learner incident${needsAttention === 1 ? '' : 's'} still need attention`)
    } catch (err) {
      toastError(apiError(err))
    } finally {
      setSyncing(false)
    }
  }

  // Sync once when the app opens with saved drafts or when connectivity returns.
  // A failed attempt remains available for manual retry; do not create an automatic
  // retry loop while the network is nominally online but the API is unavailable.
  useEffect(() => {
    if (!online || !drafts.length) {
      autoSyncAttempted.current = false
      return
    }
    if (syncing || autoSyncAttempted.current) return
    autoSyncAttempted.current = true
    void sync()
  }, [online, drafts.length, syncing])

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Offline-first"
        title="Offline drafts"
        subtitle="Incidents captured when the network dropped. They are stored on this device until you sync them."
        actions={
          drafts.length > 0 && (
            <Button icon={CloudUpload} loading={syncing} onClick={sync}>
              Sync all drafts
            </Button>
          )
        }
      />

      {!drafts.length ? (
        <Card>
          <EmptyState
            icon={CloudOff}
            title="No offline drafts on this device"
            message="If the API is unreachable while recording an incident, ConductNexus saves it here automatically so no report is lost."
            action={<Link to="/incidents/new" className="text-sm font-semibold text-brand-600 hover:underline">Record an incident</Link>}
          />
        </Card>
      ) : (
        <div className="space-y-3">
          <Alert tone="warning" title={`${drafts.length} draft${drafts.length === 1 ? '' : 's'} waiting`}>
            Each draft keeps its original client submission ID, so syncing twice cannot create duplicate incidents.
          </Alert>

          {drafts.map((draft) => {
            const draftResults = results.filter((r) => r.localId.startsWith(`${draft.localId}:`))
            return (
              <Card key={draft.localId} className="p-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{draft.studentNames.length === 1 ? draft.studentNames[0] : `${draft.studentNames.length} learners`}</span>
                      <Badge tone="ochre">{draft.offenceName}</Badge>
                      {draft.safeguarding && <Badge tone="danger">Safeguarding</Badge>}
                      {draftResults.map((result) => (
                        <Badge key={result.localId} tone={statusTone[result.status]}>
                          {result.reference ?? result.status}
                        </Badge>
                      ))}
                    </div>
                    {draft.studentNames.length > 1 && (
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        {draft.studentNames.map((name, index) => `${name}${draft.studentRefs[index] ? ` (${draft.studentRefs[index]})` : ''}`).join(' · ')}
                      </p>
                    )}
                    <p className="mt-2 max-w-2xl text-sm text-slate-600 dark:text-slate-300">{draft.description}</p>
                    <p className="mt-2 text-xs text-slate-400">
                      Occurred {formatDateTime(draft.occurredAt)} · saved {formatDateTime(draft.savedAt)}
                      {draft.location ? ` · ${draft.location}` : ''}
                    </p>
                    {draftResults.filter((result) => result.error).map((result) => (
                      <p key={result.localId} className="mt-2 text-xs text-red-600 dark:text-red-400">{result.error}</p>
                    ))}
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button size="sm" variant="ghost" icon={Trash2} onClick={() => { void removeOfflineDraft(draft.localId).then(refresh) }}>
                      Discard
                    </Button>
                  </div>
                </div>
              </Card>
            )
          })}

          <Card>
            <CardHeader title="Device storage" subtitle="Drafts never leave this device until you press sync." />
            <div className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
              <span className="text-slate-500">Clearing removes unsynced work permanently.</span>
              <Button
                variant="danger"
                size="sm"
                icon={Trash2}
                onClick={() => {
                  if (window.confirm('Discard every offline draft on this device? This cannot be undone.')) {
                    void clearOfflineDrafts().then(() => {
                      setResults([])
                      refresh()
                    })
                  }
                }}
              >
                Clear all drafts
              </Button>
            </div>
          </Card>
        </div>
      )}

      {results.length > 0 && (
        <Card>
          <CardHeader title="Last sync results" subtitle="Server verdict for each local draft" actions={<Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => setResults([])}>Clear</Button>} />
          <ul className="divide-y divide-line text-sm dark:divide-[#1f2f49]">
            {results.map((r) => (
              <li key={r.localId} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="flex items-center gap-2">
                  <StatusBadge status={r.status} />
                  <span className="font-mono text-xs text-slate-400">{r.reference ?? r.localId}</span>
                </span>
                {r.error && <span className="text-xs text-red-600">{r.error}</span>}
                {r.incidentId && <Link to={`/incidents/${r.incidentId}`} className="text-xs font-semibold text-brand-600 hover:underline">Open incident</Link>}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  )
}
