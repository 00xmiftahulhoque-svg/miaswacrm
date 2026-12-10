import { NextResponse } from 'next/server'
import { getSessionUser, resolveProfileAccountId } from '@/lib/auth/session-user'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  getPhoneNumberRegistrationState,
  getSubscribedApps,
  verifyPhoneNumber,
} from '@/lib/whatsapp/meta-api'
import { explainMetaError } from '@/lib/whatsapp/meta-error-explain'
import { isMetaTestNumber } from '@/lib/whatsapp/waba-pairing'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * GET /api/whatsapp/config/verify-registration
 *
 * Diagnostic endpoint — confirms the user's saved phone number is
 * reachable, subscribed, and ready to receive webhooks from Meta.
 * Never returns tokens or PINs.
 */
export async function GET() {
  const session = await getSessionUser()
  if (!session.ok) return session.response
  const { supabase, user } = session

  const limit = checkRateLimit(`whatsapp-admin:${user.id}`, RATE_LIMITS.whatsappAdmin)
  if (!limit.success) return rateLimitResponse(limit)

  // whatsapp_config is per account (017), so teammates see the same state.
  const accountId = await resolveProfileAccountId(supabase, user.id)
  if (!accountId) {
    return NextResponse.json({
      live: false,
      checks: { config_exists: false },
      message: t('common.profileNotLinked'),
    })
  }

  const { data: config } = await supabase
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', accountId)
    .maybeSingle()

  if (!config) {
    return NextResponse.json({
      live: false,
      checks: { config_exists: false },
      message: t('whatsappConfig.noConfigShort'),
    })
  }

  let accessToken: string
  try {
    accessToken = decrypt(config.access_token)
  } catch {
    return NextResponse.json({
      live: false,
      checks: {
        config_exists: true,
        token_decryptable: false,
      },
      message:
        t('whatsappConfig.tokenUndecryptable'),
    })
  }

  const checks: {
    config_exists: boolean
    token_decryptable: boolean
    phone_metadata_ok: boolean
    is_test_number: boolean
    waba_subscribed_to_app: boolean | null
    locally_marked_registered: boolean
    webhook_signature_configured: boolean
  } = {
    config_exists: true,
    token_decryptable: true,
    phone_metadata_ok: false,
    is_test_number: false,
    waba_subscribed_to_app: null,
    locally_marked_registered: config.registered_at != null,
    webhook_signature_configured: Boolean(process.env.META_APP_SECRET?.trim()),
  }
  const errors: string[] = []
  const metaCtx = { phoneNumberId: config.phone_number_id, wabaId: config.waba_id }

  // 1. Phone metadata
  let basePhoneInfo: { verified_name?: string } | null = null
  try {
    basePhoneInfo = await verifyPhoneNumber({
      phoneNumberId: config.phone_number_id,
      accessToken,
    })
    checks.phone_metadata_ok = true
  } catch (err) {
    const explained = explainMetaError(err, 'verify_number', metaCtx)
    errors.push(
      t('whatsappConfig.phoneCheckFailed', { message: explained.summary }),
    )
  }

  // 2. Best-effort live registration metadata from Meta Graph API
  let metaPhoneStatus: {
    status?: string
    code_verification_status?: string
    platform_type?: string
    account_mode?: string
    verified_name?: string
  } | null = null
  try {
    const regState = await getPhoneNumberRegistrationState({
      phoneNumberId: config.phone_number_id,
      accessToken,
    })
    metaPhoneStatus = {
      status: regState.status,
      code_verification_status: regState.code_verification_status,
      platform_type: regState.platform_type,
      account_mode: regState.account_mode,
      verified_name: regState.verified_name ?? basePhoneInfo?.verified_name,
    }
  } catch {
    if (basePhoneInfo) {
      metaPhoneStatus = { verified_name: basePhoneInfo.verified_name }
    }
  }

  const isTestNumber = isMetaTestNumber(metaPhoneStatus ?? basePhoneInfo)
  checks.is_test_number = isTestNumber
  if (isTestNumber && !checks.locally_marked_registered) {
    const nowIso = new Date().toISOString()
    const { error: syncErr } = await supabase
      .from('whatsapp_config')
      .update({
        registered_at: nowIso,
        last_registration_error: null,
        updated_at: nowIso,
      })
      .eq('account_id', accountId)
    if (!syncErr) {
      checks.locally_marked_registered = true
      config.registered_at = nowIso
    } else {
      // Viewers cannot update the row via RLS, yet the Meta test number is ready.
      checks.locally_marked_registered = true
    }
  }

  // 3. WABA subscription — only meaningful if we have a waba_id
  if (config.waba_id) {
    try {
      const subs = await getSubscribedApps({
        wabaId: config.waba_id,
        accessToken,
      })
      checks.waba_subscribed_to_app = subs.length > 0
      if (!checks.waba_subscribed_to_app) {
        errors.push(
          t('whatsappConfig.wabaNoApps'),
        )
      }
    } catch (err) {
      const explained = explainMetaError(err, 'subscribed_apps', metaCtx)
      errors.push(
        t('whatsappConfig.wabaCheckFailed', { message: explained.summary }),
      )
    }
  } else {
    errors.push(
      t('whatsappConfig.noWabaId'),
    )
  }

  if (!isTestNumber && !checks.locally_marked_registered) {
    const metaHint = metaPhoneStatus?.platform_type
      ? ` (Meta reports platform=${metaPhoneStatus.platform_type}, status=${metaPhoneStatus.status ?? 'unknown'})`
      : ''
    errors.push(
      `Phone number has not been registered with POST /{phone_number_id}/register from WACRM${metaHint}. Enter your 6-digit two-step verification PIN and click Save Configuration.`,
    )
  }

  if (!checks.webhook_signature_configured) {
    errors.push(
      'META_APP_SECRET is not configured on this server — incoming WhatsApp webhook POST events will be rejected with HTTP 401 until it is set.',
    )
  }

  const registrationReady = isTestNumber || checks.locally_marked_registered
  const live =
    checks.phone_metadata_ok &&
    (checks.waba_subscribed_to_app ?? false) &&
    registrationReady &&
    checks.webhook_signature_configured

  return NextResponse.json({
    live,
    is_test_number: isTestNumber,
    checks,
    meta_phone_status: metaPhoneStatus,
    errors,
    last_registration_error: config.last_registration_error ?? null,
    registered_at: config.registered_at ?? null,
    subscribed_apps_at: config.subscribed_apps_at ?? null,
  })
}
