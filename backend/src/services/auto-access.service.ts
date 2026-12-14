import { AccessRequest, Role, User, UserRole } from '../models/core.js'
import { ApiError } from '../shared/errors.js'
import { env } from '../config/env.js'
import { isRequestableRole } from '../shared/roles.js'
import { hashPassword } from './auth.service.js'
import { accessApprovedEmail, sendMail } from './email.service.js'
import { sendWhatsAppText } from './communication.service.js'
import { writeAudit } from './audit.service.js'

type Input = {
  name: string
  email: string
  phone?: string
  requestedRole: string
  reason?: string
  password: string
}

/**
 * Public registration activates the account immediately with least-privilege
 * TEACHER access. A requested leadership/operations role is recorded for an
 * administrator to verify and grant separately; public registration must never
 * be a way to self-assign elevated school permissions.
 */
export async function autoApproveAccessRequest(input: Input): Promise<{ message: string; alreadyExists?: boolean }> {
  const email = input.email.trim().toLowerCase()
  const requestedRole = input.requestedRole.trim().toUpperCase()
  if (!isRequestableRole(requestedRole)) {
    throw ApiError.badRequest('That role cannot be requested from the sign-in page.')
  }

  if (await User.exists({ email })) {
    return {
      message: 'If this email already has an account, sign in or use Forgot password. Otherwise, your account is now active with standard Teacher access.',
      alreadyExists: true,
    }
  }

  const teacherRole = await Role.findOne({ key: 'TEACHER' })
  if (!teacherRole) throw ApiError.internal('Teacher role is not configured. Contact the system administrator.')

  const user = await User.create({
    name: input.name.trim(),
    email,
    phone: input.phone?.trim() || undefined,
    position: teacherRole.name,
    passwordHash: await hashPassword(input.password),
    emailVerified: false,
    status: 'active',
    mustChangePassword: false,
  })

  await UserRole.create({
    userId: user._id,
    roleId: teacherRole._id,
    assignedAt: new Date(),
  })

  const request = await AccessRequest.create({
    name: user.name,
    email,
    phone: user.phone,
    requestedRole,
    reason: input.reason?.trim(),
    // The account itself is active immediately. Keep a non-Teacher role
    // request pending so the administrator's existing review queue can grant
    // the additional permissions after checking the person's school role.
    status: requestedRole === 'TEACHER' ? 'approved' : 'pending',
    reviewedAt: requestedRole === 'TEACHER' ? new Date() : undefined,
    userId: user._id,
    decisionNote: requestedRole === 'TEACHER'
      ? 'Automatically approved; standard Teacher access activated.'
      : `Account automatically activated with standard Teacher access. Requested role ${requestedRole} awaits administrator verification and assignment.`,
    notifications: { email: false, whatsapp: false },
  })

  const link = `${env.APP_URL}/login`
  const mail = await sendMail({ to: email, ...accessApprovedEmail(user.name, teacherRole.name, link) })
  let whatsappDelivered = false
  if (user.phone) {
    const result = await sendWhatsAppText(
      user.phone,
      `Hello ${user.name}, your ConductNexus account is active. Your current access: ${teacherRole.name}. Sign in: ${link}.${requestedRole === 'TEACHER' ? '' : ` Your requested ${requestedRole} role will be reviewed by the school administrator before extra permissions are granted.`}`,
    )
    whatsappDelivered = result.ok
  }

  request.notifications = { email: mail.delivered, whatsapp: whatsappDelivered }
  await request.save()

  await writeAudit({
    action: 'access_request.auto_approved',
    resourceType: 'AccessRequest',
    resourceId: String(request._id),
    after: {
      email,
      userId: String(user._id),
      requestedRole,
      grantedRole: 'TEACHER',
      emailDelivered: mail.delivered,
      whatsappDelivered,
    },
  })

  return {
    message: 'Your account is active. You can sign in now with the email address and password you just created. Standard Teacher access is enabled; any higher requested role requires school administrator verification.',
  }
}
