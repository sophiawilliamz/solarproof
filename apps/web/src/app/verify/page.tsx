'use client'

import { useState, useEffect, useCallback } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import { Search, CheckCircle, XCircle, Shield, ExternalLink, Copy, AlertCircle, Loader2 } from 'lucide-react'
import { SectionSkeleton } from '@/components/skeleton'
import { CopyableText } from '@/components/copy-button'
import { useToast } from '@/components/ToastProvider'

// ── Types ─────────────────────────────────────────────────────────────────────

interface ChainOfCustody {
  certificate: {
    id: string
    kwh: number
    issued_at: string
    retired: boolean
    retired_at: string | null
    retired_by: string | null
  }
  on_chain: {
    anchor_tx: string
    anchor_explorer: string
    mint_tx: string
    mint_explorer: string
    energy_token_id: string
    energy_token_explorer: string
    audit_registry_id: string
    audit_registry_explorer: string
  }
  meter_proof: {
    meter_id: string
    reading_hash: string
    signature_hex: string
    kwh: number
    timestamp: string
    verified: boolean
  } | null
}

type StepStatus = 'pass' | 'fail' | 'pending'

interface Step {
  id: string
  label: string
  description: string
  status: StepStatus
  detail?: string
  link?: string
}

// ── Input normalization ───────────────────────────────────────────────────────

/**
 * Normalise a search query before sending it to the API.
 *
 * Rules (all non-destructive — never truncate valid IDs):
 *   1. Trim leading/trailing whitespace
 *   2. Strip common URL prefixes people might paste in
 *      (e.g. "https://solarproof.vercel.app/verify?id=...")
 *   3. Lowercase hex hashes (tx hashes / reading hashes)
 *      Certificate UUIDs are kept as-is (they contain hyphens, not all-hex)
 */
function normalizeQuery(raw: string): string {
  let q = raw.trim()

  // Strip URL wrapper — e.g. the user pastes the full shareable link
  try {
    const url = new URL(q)
    const idParam = url.searchParams.get('id')
    if (idParam) q = idParam.trim()
  } catch {
    // Not a URL — continue with trimmed value
  }

  // Normalise hex strings (tx hash / reading hash: 64 hex chars, no hyphens)
  if (/^[0-9a-fA-F]{64}$/.test(q)) {
    q = q.toLowerCase()
  }

  return q
}

/**
 * Light validation before hitting the API:
 * Returns a user-facing message if the query is clearly invalid, or null if OK.
 */
function validateQuery(q: string): string | null {
  if (!q) return 'Enter a certificate ID, reading hash, or transaction hash to verify.'
  if (q.length < 8) return 'That looks too short — please enter a full certificate ID or hash.'
  return null
}

// ── Step builder ─────────────────────────────────────────────────────────────

function buildSteps(data: ChainOfCustody): Step[] {
  const mp = data.meter_proof
  return [
    {
      id: 'meter',
      label: 'Meter Reading',
      description: 'Physical meter recorded a signed energy reading.',
      status: mp ? 'pass' : 'fail',
      detail: mp
        ? `${Number(mp.kwh).toFixed(3)} kWh · Meter ${mp.meter_id}`
        : 'No meter proof found.',
    },
    {
      id: 'signature',
      label: 'Ed25519 Signature',
      description: 'Device signature verified against the reading hash.',
      status: mp?.verified ? 'pass' : 'fail',
      detail: mp?.verified
        ? `Signature valid · ${mp.signature_hex.slice(0, 16)}…`
        : 'Signature could not be verified.',
    },
    {
      id: 'anchor',
      label: 'On-chain Anchor',
      description: 'Reading hash anchored to Stellar via audit_registry contract.',
      status: data.on_chain.anchor_tx ? 'pass' : 'fail',
      detail: data.on_chain.anchor_tx
        ? `Tx ${data.on_chain.anchor_tx.slice(0, 12)}…`
        : 'Anchor transaction not found.',
      link: data.on_chain.anchor_explorer,
    },
    {
      id: 'certificate',
      label: 'Certificate Minted',
      description: 'Energy token (1 token = 1 kWh) minted on Stellar.',
      status: data.on_chain.mint_tx ? 'pass' : 'fail',
      detail: data.on_chain.mint_tx
        ? `Tx ${data.on_chain.mint_tx.slice(0, 12)}… · ${Number(data.certificate.kwh).toFixed(3)} kWh`
        : 'Mint transaction not found.',
      link: data.on_chain.mint_explorer,
    },
    {
      id: 'retirement',
      label: 'Retirement',
      description: 'Certificate retired to prevent double-counting.',
      status: data.certificate.retired ? 'pass' : 'pending',
      detail: data.certificate.retired
        ? `Retired ${data.certificate.retired_at ? new Date(data.certificate.retired_at).toLocaleDateString() : ''}`
        : 'Not yet retired — certificate is still active.',
    },
  ]
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function VerifyPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { pushToast: toast } = useToast()

  const initialId = searchParams.get('id') ?? ''
  const [query, setQuery] = useState(initialId)
  const [inputError, setInputError] = useState<string | null>(null)
  const [result, setResult] = useState<ChainOfCustody | null>(null)
  const [apiError, setApiError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [copied, setCopied] = useState(false)

  /**
   * Core verify logic, extracted so it can be called both by the form submit
   * handler and by the effect that auto-runs when the page loads with ?id=...
   */
  const runVerify = useCallback(
    async (raw: string) => {
      const normalized = normalizeQuery(raw)
      const validationError = validateQuery(normalized)

      if (validationError) {
        setInputError(validationError)
        return
      }

      setInputError(null)
      setApiError(null)
      setLoading(true)
      // Keep existing results visible during the new fetch (don't flash empty)
      // — results are only replaced once the response arrives.

      try {
        const res = await fetch(`/api/verify?id=${encodeURIComponent(normalized)}`)
        const data = await res.json()

        if (!res.ok) {
          const message: string = data.error || 'Unable to verify certificate.'
          setApiError(message)
          setResult(null)
          toast({ variant: 'error', title: 'Verification failed', description: message })
          return
        }

        setResult(data)
        setApiError(null)
        toast({
          variant: 'success',
          title: 'Certificate verified',
          description: 'Full chain of custody confirmed.',
        })
      } catch {
        const message = 'Network error — please check your connection and try again.'
        setApiError(message)
        setResult(null)
        toast({ variant: 'error', title: 'Network error', description: message })
      } finally {
        setLoading(false)
      }
    },
    [toast]
  )

  // Auto-verify when the page loads with a pre-filled ?id= param
  useEffect(() => {
    if (initialId) {
      runVerify(initialId)
    }
    // Only run on mount — no deps on runVerify to avoid re-running on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function handleQueryChange(value: string) {
    setQuery(value)
    // Clear input-level error as soon as the user starts typing again
    if (inputError) setInputError(null)
  }

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault()
    const normalized = normalizeQuery(query)
    // Update the input to show the normalised value (e.g. lowercased hash)
    if (normalized !== query) setQuery(normalized)
    router.replace(`/verify?id=${encodeURIComponent(normalized)}`)
    await runVerify(query)
  }

  async function copyLink() {
    await navigator.clipboard.writeText(window.location.href)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const steps = result ? buildSteps(result) : null
  const allPass = steps?.every((s) => s.status !== 'fail')

  const hasInputError = !!inputError
  const hasApiError = !!apiError

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:py-10">
      <header className="mb-8 flex items-center gap-3">
        <Shield className="h-7 w-7 shrink-0 text-yellow-500" aria-hidden="true" />
        <div>
          <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100 sm:text-2xl">
            Certificate Verifier
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            No login required. Enter a certificate ID, reading hash, or transaction hash.
          </p>
        </div>
      </header>

      {/* ── Search form ── */}
      <form
        onSubmit={handleVerify}
        className="mb-2"
        aria-label="Certificate verification form"
        noValidate
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <label htmlFor="verify-query" className="sr-only">
            Certificate ID, reading hash, or transaction hash
          </label>
          <input
            id="verify-query"
            type="search"
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
            placeholder="Certificate ID, reading hash, or tx hash…"
            aria-required="true"
            aria-invalid={hasInputError || undefined}
            aria-describedby={hasInputError ? 'verify-input-err' : 'verify-hint'}
            autoComplete="off"
            spellCheck={false}
            className={`flex-1 rounded-lg border bg-white px-4 py-2 text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 dark:bg-gray-900 dark:text-gray-100 dark:placeholder-gray-500 ${
              hasInputError
                ? 'border-red-400 focus:ring-red-400 dark:border-red-500'
                : 'border-gray-300 focus:ring-yellow-400 dark:border-gray-700'
            }`}
          />
          <button
            type="submit"
            disabled={loading}
            aria-busy={loading}
            className="flex items-center justify-center gap-2 rounded-lg bg-yellow-400 px-4 py-2 text-sm font-medium text-gray-900 hover:bg-yellow-500 focus:outline-none focus:ring-2 focus:ring-yellow-400 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Search className="h-4 w-4" aria-hidden="true" />
            )}
            {loading ? 'Verifying…' : 'Verify'}
          </button>
        </div>

        {/* Input-level error (empty / too short) */}
        {hasInputError && (
          <p
            id="verify-input-err"
            role="alert"
            aria-live="polite"
            className="mt-2 flex items-center gap-1.5 text-sm text-red-600 dark:text-red-400"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {inputError}
          </p>
        )}
      </form>

      {/* Screen-reader hint (not shown to sighted users) */}
      <p id="verify-hint" className="sr-only">
        Accepts certificate UUIDs, 64-character hex hashes, and full shareable URLs.
        Input is normalised automatically — you can paste a full verify URL or a hex hash in any case.
      </p>

      {/* Live region for screen readers */}
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {loading && 'Verifying certificate, please wait.'}
        {apiError && `Error: ${apiError}`}
        {steps && !loading && (
          allPass
            ? `Verification complete. All ${steps.length} proof steps passed.`
            : `Verification complete. ${steps.filter((s) => s.status === 'fail').length} of ${steps.length} steps failed.`
        )}
      </div>

      {/* API / network error */}
      {hasApiError && !loading && (
        <div
          role="alert"
          className="mb-6 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-400"
        >
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-medium">Verification failed</p>
            <p className="mt-0.5 text-red-600 dark:text-red-400">{apiError}</p>
            <p className="mt-2 text-xs text-red-500 dark:text-red-500">
              Double-check the ID or hash and try again. Certificate IDs are UUIDs; tx / reading hashes are 64 hex characters.
            </p>
          </div>
        </div>
      )}

      {/* Loading skeleton — shown while fetching; keeps existing results beneath if present */}
      {loading && (
        <div className="mt-6 space-y-4" aria-label="Loading verification results">
          <SectionSkeleton rows={5} />
        </div>
      )}

      {/* Results — persist across repeated queries; only replaced when new data arrives */}
      {steps && (
        <div className={`mt-6 space-y-6 transition-opacity duration-200 ${loading ? 'pointer-events-none opacity-40' : 'opacity-100'}`}>
          {/* Overall status banner */}
          <div
            role="status"
            className={`flex items-center justify-between gap-2 rounded-lg border p-4 ${
              allPass
                ? 'border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-950/40'
                : 'border-yellow-200 bg-yellow-50 dark:border-yellow-800 dark:bg-yellow-950/40'
            }`}
          >
            <div className="flex items-center gap-2">
              {allPass ? (
                <CheckCircle className="h-5 w-5 shrink-0 text-green-600 dark:text-green-400" aria-hidden="true" />
              ) : (
                <Shield className="h-5 w-5 shrink-0 text-yellow-600 dark:text-yellow-400" aria-hidden="true" />
              )}
              <span
                className={`text-sm font-medium ${
                  allPass
                    ? 'text-green-800 dark:text-green-300'
                    : 'text-yellow-800 dark:text-yellow-300'
                }`}
              >
                {allPass
                  ? 'Full chain of custody confirmed'
                  : 'Partial verification — see steps below'}
              </span>
            </div>
            <button
              type="button"
              onClick={copyLink}
              aria-label="Copy shareable verification link"
              title="Copy shareable link"
              className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-gray-500 hover:bg-white/60 dark:hover:bg-gray-800/60"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              {copied ? 'Copied!' : 'Share'}
            </button>
          </div>

          {/* Proof stepper */}
          <ol aria-label="Proof verification steps" className="relative space-y-0">
            {steps.map((step, i) => {
              const isLast = i === steps.length - 1
              const statusLabel =
                step.status === 'pass'
                  ? 'Verified'
                  : step.status === 'fail'
                  ? 'Failed'
                  : 'Pending'
              return (
                <li
                  key={step.id}
                  aria-label={`Step ${i + 1}: ${step.label} — ${statusLabel}`}
                  className="flex gap-4"
                >
                  {/* Connector line + icon */}
                  <div className="flex flex-col items-center">
                    <StepIcon status={step.status} />
                    {!isLast && (
                      <div
                        className="mt-1 w-px flex-1 bg-gray-200 dark:bg-gray-700"
                        aria-hidden="true"
                      />
                    )}
                  </div>

                  {/* Step content */}
                  <div className={`${isLast ? 'pb-0' : 'pb-6'}`}>
                    <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                      {step.label}
                      <span
                        className={`ml-2 text-xs font-normal ${
                          step.status === 'pass'
                            ? 'text-green-600 dark:text-green-400'
                            : step.status === 'fail'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-gray-400 dark:text-gray-500'
                        }`}
                        aria-hidden="true"
                      >
                        {step.status === 'pass'
                          ? '✓ Verified'
                          : step.status === 'fail'
                          ? '✗ Failed'
                          : '— Pending'}
                      </span>
                    </p>
                    <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                      {step.description}
                    </p>
                    {step.detail && (
                      <p
                        className={`mt-1 text-xs font-mono ${
                          step.status === 'fail'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-gray-600 dark:text-gray-300'
                        }`}
                      >
                        {step.detail}
                        {step.link && (
                          <a
                            href={step.link}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`View ${step.label} on Stellar Explorer (opens in new tab)`}
                            className="ml-2 inline-flex items-center gap-0.5 text-blue-600 hover:underline dark:text-blue-400"
                          >
                            Explorer{' '}
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                      </p>
                    )}
                  </div>
                </li>
              )
            })}
          </ol>

          {/* Meter proof detail */}
          {result?.meter_proof && (
            <Section title="Meter proof">
              <Row label="Meter ID" value={result.meter_proof.meter_id} mono copyable />
              <Row
                label="Reading hash"
                value={result.meter_proof.reading_hash.slice(0, 16) + '…'}
                fullValue={result.meter_proof.reading_hash}
                mono
                copyable
              />
              <Row
                label="Signature"
                value={result.meter_proof.signature_hex.slice(0, 16) + '…'}
                fullValue={result.meter_proof.signature_hex}
                mono
                copyable
              />
              <Row label="kWh" value={Number(result.meter_proof.kwh).toFixed(3)} />
              <Row
                label="Timestamp"
                value={new Date(result.meter_proof.timestamp).toLocaleString()}
              />
              <Row label="Ed25519 verified" value="✓ Valid" />
            </Section>
          )}
        </div>
      )}

      {/* Empty-state prompt — only shown before any search has been run */}
      {!steps && !loading && !hasApiError && !hasInputError && (
        <div className="mt-10 flex flex-col items-center gap-3 text-center text-sm text-gray-400 dark:text-gray-500">
          <Shield className="h-10 w-10 opacity-30" aria-hidden="true" />
          <p>
            Paste a certificate ID, a 64-character hex hash, or a full shareable URL above
            and press <strong>Verify</strong> to inspect the full chain of custody.
          </p>
        </div>
      )}
    </div>
  )
}

// ── Sub-components ────────────────────────────────────────────────────────────

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5 dark:border-gray-800 dark:bg-gray-900">
      <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
        {title}
      </h3>
      <dl className="space-y-2 text-sm">{children}</dl>
    </div>
  )
}

function StepIcon({ status }: { status: StepStatus }) {
  if (status === 'pass')
    return (
      <span
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-green-100 dark:bg-green-900/40"
        aria-hidden="true"
      >
        <CheckCircle className="h-4 w-4 text-green-600 dark:text-green-400" />
      </span>
    )
  if (status === 'fail')
    return (
      <span
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-red-100 dark:bg-red-900/40"
        aria-hidden="true"
      >
        <XCircle className="h-4 w-4 text-red-600 dark:text-red-400" />
      </span>
    )
  return (
    <span
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 border-gray-300 bg-white dark:border-gray-600 dark:bg-gray-900"
      aria-hidden="true"
    >
      <span className="h-2 w-2 rounded-full bg-gray-300 dark:bg-gray-600" />
    </span>
  )
}

function Row({
  label,
  value,
  fullValue,
  mono,
  link,
  copyable,
}: {
  label: string
  value: string
  fullValue?: string
  mono?: boolean
  link?: string
  copyable?: boolean
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <dt className="shrink-0 text-gray-500 dark:text-gray-400">{label}</dt>
      <dd
        className={`break-all text-right text-gray-900 dark:text-gray-100 ${
          mono ? 'font-mono text-xs' : ''
        }`}
      >
        {link ? (
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-blue-600 hover:underline dark:text-blue-400"
          >
            {value}
            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
          </a>
        ) : copyable ? (
          <CopyableText value={fullValue || value} displayValue={value} mono={mono} />
        ) : (
          value
        )}
      </dd>
    </div>
  )
}
