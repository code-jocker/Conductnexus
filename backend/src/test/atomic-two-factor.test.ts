import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import mongoose from 'mongoose'
import { createApp } from '../app.js'
import { connectDatabase, disconnectDatabase } from '../config/db.js'
import { Role, User, UserRole } from '../models/core.js'
import { hashPassword } from '../services/auth.service.js'
import { seedRbac } from '../services/seed.service.js'

const PASSWORD = 'AtomicOtpTest2026'
let app: Express

async function createAdmin(email: string) {
  const user = await User.create({
    name: 'Atomic OTP Administrator',
    email,
    passwordHash: await hashPassword(PASSWORD),
    emailVerified: true,
    status: 'active',
  })
  const role = await Role.findOne({ key: 'ADMIN' })
  if (!role) throw new Error('ADMIN role missing')
  await UserRole.create({ userId: user._id, roleId: role._id, assignedAt: new Date() })
  return user
}

async function beginLogin(email: string) {
  const response = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password: PASSWORD })
  expect(response.status).toBe(200)
  expect(response.body.data.twoFactorRequired).toBe(true)
  expect(response.body.data.challenge).toBeTruthy()
  expect(response.body.data.devCode).toBeTruthy()
  return {
    challenge: response.body.data.challenge as string,
    code: response.body.data.devCode as string,
  }
}

beforeAll(async () => {
  app = createApp()
  await connectDatabase()
  await mongoose.connection.dropDatabase()
  await seedRbac()
})

afterAll(async () => {
  await mongoose.connection.dropDatabase().catch(() => undefined)
  await disconnectDatabase()
})

describe('atomic administrator two-factor verification', () => {
  it('allows only one concurrent request to consume a valid code', async () => {
    const email = 'atomic-once@test.rw'
    await createAdmin(email)
    const { challenge, code } = await beginLogin(email)

    const responses = await Promise.all([
      request(app).post('/api/v1/auth/2fa/verify').send({ challenge, code }),
      request(app).post('/api/v1/auth/2fa/verify').send({ challenge, code }),
    ])

    expect(responses.filter((response) => response.status === 200)).toHaveLength(1)
    expect(responses.filter((response) => response.status === 401)).toHaveLength(1)
  })

  it('atomically enforces the failed-attempt limit under concurrent requests', async () => {
    const email = 'atomic-attempts@test.rw'
    const user = await createAdmin(email)
    const { challenge } = await beginLogin(email)

    const responses = await Promise.all(
      Array.from({ length: 6 }, () =>
        request(app).post('/api/v1/auth/2fa/verify').send({ challenge, code: '000000' }),
      ),
    )
    expect(responses.every((response) => response.status === 401 || response.status === 429)).toBe(true)

    const refreshed = await User.findById(user._id).select('+twoFactorCodeHash +twoFactorAttempts')
    expect(refreshed?.twoFactorCodeHash).toBeUndefined()
    expect(refreshed?.twoFactorAttempts ?? 0).toBe(0)
  })
})
